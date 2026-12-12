import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const ALLOWED_ORIGIN = "https://logeqtl.github.io";
const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function getKeySet(name: string, legacyName: string): string {
  const raw = Deno.env.get(name);
  if (raw) {
    const keys = JSON.parse(raw);
    if (keys.default) return keys.default;
  }
  const legacy = Deno.env.get(legacyName);
  if (legacy) return legacy;
  throw new Error("Secret " + name + " is not configured.");
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply({ message: "Método não permitido." }, 405);

  try {
    const authorization = request.headers.get("Authorization") || "";
    const accessToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!accessToken) return reply({ message: "Sessão obrigatória." }, 401);

    const url = Deno.env.get("SUPABASE_URL");
    if (!url) throw new Error("SUPABASE_URL is not configured.");

    const publishableKey = getKeySet("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const secretKey = getKeySet("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");

    const userClient = createClient(url, publishableKey, {
      global: { headers: { Authorization: "Bearer " + accessToken } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    const { data: authData, error: authError } = await userClient.auth.getUser(accessToken);
    if (authError || !authData.user) return reply({ message: "Sessão inválida ou expirada." }, 401);

    const adminClient = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });

    const { data: actor, error: actorError } = await adminClient
      .from("profiles")
      .select("id, role, approval_status, is_blocked")
      .eq("id", authData.user.id)
      .maybeSingle();

    if (actorError || !actor || actor.role !== "admin" ||
        actor.approval_status !== "approved" || actor.is_blocked) {
      return reply({ message: "Acesso negado. Somente administradores aprovados podem gerenciar usuários." }, 403);
    }

    const body = await request.json();
    const action = String(body.action || "");

    if (action === "list") {
      const { data, error } = await adminClient
        .from("profiles")
        .select("id, username, email, phone, role, approval_status, is_blocked, created_at, approved_at")
        .order("created_at", { ascending: false });

      if (error) {
        console.error("Admin user list failed:", error.message);
        return reply({ message: "Não foi possível carregar os usuários." }, 500);
      }
      return reply({ users: data || [] });
    }

    if (action === "set_status") {
      const userId = String(body.user_id || "");
      const status = String(body.status || "");
      if (!userId || !["approved", "rejected"].includes(status)) {
        return reply({ message: "Solicitação de alteração inválida." }, 400);
      }

      const { error } = await userClient.rpc("admin_set_user_status", {
        p_user_id: userId,
        p_status: status
      });
      if (error) {
        const statusCode = error.code === "42501" ? 403 : 400;
        return reply({ message: error.message || "Não foi possível atualizar a solicitação." }, statusCode);
      }
      return reply({ success: true });
    }

    if (action === "set_blocked") {
      const userId = String(body.user_id || "");
      const blocked = body.blocked;
      if (!userId || typeof blocked !== "boolean") {
        return reply({ message: "Solicitação de bloqueio inválida." }, 400);
      }
      if (userId === authData.user.id) {
        return reply({ message: "Por segurança, você não pode bloquear sua própria conta." }, 400);
      }

      const { data: target, error: targetError } = await adminClient
        .from("profiles")
        .select("id, role, approval_status, is_blocked")
        .eq("id", userId)
        .maybeSingle();

      if (targetError || !target) return reply({ message: "Usuário não encontrado." }, 404);
      if (target.role === "admin") return reply({ message: "A conta de outro administrador não pode ser bloqueada por este painel." }, 403);
      if (target.approval_status !== "approved") {
        return reply({ message: "Somente usuários aprovados podem ser bloqueados ou desbloqueados." }, 400);
      }
      if (target.is_blocked === blocked) {
        return reply({ success: true, message: blocked ? "Usuário já está bloqueado." : "Usuário já está desbloqueado." });
      }

      if (blocked) {
        const { error: banError } = await adminClient.auth.admin.updateUserById(userId, {
          ban_duration: "876000h"
        });
        if (banError) {
          console.error("Auth ban failed:", banError.message);
          return reply({ message: "Não foi possível aplicar o bloqueio de autenticação." }, 500);
        }

        const { error: profileError } = await adminClient
          .from("profiles")
          .update({
            is_blocked: true,
            blocked_at: new Date().toISOString(),
            blocked_by: authData.user.id
          })
          .eq("id", userId);

        if (profileError) {
          await adminClient.auth.admin.updateUserById(userId, { ban_duration: "none" });
          console.error("Profile block update failed:", profileError.message);
          return reply({ message: "Não foi possível registrar o bloqueio do usuário." }, 500);
        }
      } else {
        const { error: profileError } = await adminClient
          .from("profiles")
          .update({ is_blocked: false, blocked_at: null, blocked_by: null })
          .eq("id", userId);

        if (profileError) {
          console.error("Profile unblock update failed:", profileError.message);
          return reply({ message: "Não foi possível registrar o desbloqueio." }, 500);
        }

        const { error: unbanError } = await adminClient.auth.admin.updateUserById(userId, {
          ban_duration: "none"
        });
        if (unbanError) {
          await adminClient.from("profiles").update({
            is_blocked: true,
            blocked_at: target.is_blocked ? new Date().toISOString() : null,
            blocked_by: authData.user.id
          }).eq("id", userId);
          console.error("Auth unban failed:", unbanError.message);
          return reply({ message: "Não foi possível liberar a autenticação do usuário." }, 500);
        }
      }

      return reply({ success: true, is_blocked: blocked });
    }

    return reply({ message: "Ação administrativa desconhecida." }, 400);
  } catch (error) {
    console.error("admin-users error:", error);
    return reply({ message: "Falha interna ao gerenciar usuários." }, 500);
  }
});
