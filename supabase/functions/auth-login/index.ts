import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

function jsonResponse(body: Record<string, unknown>, status = 200) {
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
  if (request.method !== "POST") return jsonResponse({ message: "Método não permitido." }, 405);

  try {
    const body = await request.json();
    const identifier = String(body.login ?? "").trim().toLowerCase();
    const secret = String(body.password ?? "");

    if (!identifier || !secret || secret.length > 256 || identifier.length > 254) {
      return jsonResponse({ code: "INVALID_CREDENTIALS", message: "Usuário/e-mail ou senha inválidos." }, 400);
    }

    const url = Deno.env.get("SUPABASE_URL");
    if (!url) throw new Error("SUPABASE_URL is not configured.");

    const publishableKey = getKeySet("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const secretKey = getKeySet("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");

    const admin = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    const authClient = createClient(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });

    const column = identifier.includes("@") ? "email" : "username";
    const { data: profile, error: profileError } = await admin
      .from("profiles")
      .select("id, username, email, phone, role, approval_status, is_blocked")
      .eq(column, identifier)
      .maybeSingle();

    if (profileError) {
      console.error("Profile lookup failed:", profileError.message);
      return jsonResponse({ message: "Não foi possível validar o acesso. Tente novamente." }, 500);
    }
    if (!profile) {
      return jsonResponse({ code: "INVALID_CREDENTIALS", message: "Usuário/e-mail ou senha inválidos." }, 401);
    }
    if (profile.is_blocked) {
      return jsonResponse({ code: "ACCOUNT_BLOCKED", message: "Este acesso está bloqueado. Entre em contato com o administrador do GAT." }, 403);
    }

    const { data: authData, error: authError } = await authClient.auth.signInWithPassword({
      email: profile.email,
      password: secret
    });

    if (authError || !authData.session) {
      const notConfirmed = authError?.code === "email_not_confirmed" ||
        /email not confirmed/i.test(authError?.message ?? "");
      if (notConfirmed) {
        return jsonResponse({
          code: "EMAIL_NOT_CONFIRMED",
          message: "Confirme seu endereço de e-mail antes de entrar."
        }, 403);
      }
      return jsonResponse({ code: "INVALID_CREDENTIALS", message: "Usuário/e-mail ou senha inválidos." }, 401);
    }

    if (profile.approval_status === "pending") {
      return jsonResponse({
        code: "PENDING_APPROVAL",
        message: "Seu cadastro aguarda aprovação do administrador."
      }, 403);
    }

    if (profile.approval_status !== "approved") {
      return jsonResponse({
        code: "ACCOUNT_REJECTED",
        message: "Este cadastro não foi aprovado."
      }, 403);
    }

    return jsonResponse({
      session: authData.session,
      profile: {
        id: profile.id,
        username: profile.username,
        email: profile.email,
        phone: profile.phone,
        role: profile.role,
        approval_status: profile.approval_status
      }
    });
  } catch (error) {
    console.error("auth-login error:", error);
    return jsonResponse({ message: "Falha interna na autenticação." }, 500);
  }
});
