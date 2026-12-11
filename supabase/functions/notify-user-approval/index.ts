import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type",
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

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char] ?? char);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ message: "Método não permitido." }, 405);

  try {
    const authorization = request.headers.get("Authorization") ?? "";
    const accessToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!accessToken) return jsonResponse({ message: "Sessão administrativa ausente." }, 401);

    const url = Deno.env.get("SUPABASE_URL");
    if (!url) throw new Error("SUPABASE_URL is not configured.");

    const publishableKey = getKeySet("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
    const secretKey = getKeySet("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");

    const userClient = createClient(url, publishableKey, {
      global: { headers: { Authorization: "Bearer " + accessToken } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    const adminClient = createClient(url, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });

    const { data: userData, error: userError } = await userClient.auth.getUser(accessToken);
    if (userError || !userData.user) return jsonResponse({ message: "Sessão inválida ou expirada." }, 401);

    const { data: adminProfile, error: adminProfileError } = await adminClient
      .from("profiles")
      .select("id, role, approval_status")
      .eq("id", userData.user.id)
      .maybeSingle();

    if (adminProfileError || adminProfile?.role !== "admin" || adminProfile?.approval_status !== "approved") {
      return jsonResponse({ message: "Somente administradores aprovados podem enviar notificações." }, 403);
    }

    const body = await request.json();
    const userId = body.user_id;
    const status = body.status;
    if (typeof userId !== "string" || !["approved", "rejected"].includes(status)) {
      return jsonResponse({ message: "Solicitação inválida." }, 400);
    }

    const { data: target, error: targetError } = await adminClient
      .from("profiles")
      .select("username, email, approval_status")
      .eq("id", userId)
      .maybeSingle();

    if (targetError || !target || target.approval_status !== status) {
      return jsonResponse({ message: "O cadastro não foi encontrado no status esperado." }, 404);
    }

    const resendKey = Deno.env.get("RESEND_API_KEY");
    const from = Deno.env.get("RESEND_FROM_EMAIL");
    if (!resendKey || !from) {
      return jsonResponse({
        message: "A aprovação foi registrada, mas o envio de e-mail ainda não está configurado. Cadastre RESEND_API_KEY e RESEND_FROM_EMAIL nos Secrets das Edge Functions."
      }, 503);
    }

    const approved = status === "approved";
    const subject = approved ? "Acesso ao GAT aprovado" : "Atualização sobre seu cadastro no GAT";
    const title = approved ? "Seu acesso foi aprovado!" : "Seu cadastro não foi aprovado";
    const bodyText = approved
      ? "Seu cadastro foi aprovado pelo administrador. Você já pode acessar a plataforma GAT usando seu usuário/e-mail e senha."
      : "Seu cadastro não foi aprovado pelo administrador. Se precisar de mais informações, entre em contato com a equipe responsável.";
    const html = '<!doctype html><html lang="pt-BR"><body style="font-family:Arial,sans-serif;color:#0f172a"><div style="max-width:560px;margin:30px auto;padding:28px;border:1px solid #e2e8f0;border-radius:16px"><h2 style="margin:0 0 16px">' +
      title + '</h2><p>Olá, ' + escapeHtml(target.username) + '.</p><p>' + bodyText +
      '</p><p style="margin-top:26px;color:#64748b;font-size:12px">GAT · Obras AT</p></div></body></html>';

    const mailResponse = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + resendKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ from: from, to: [target.email], subject: subject, html: html })
    });

    if (!mailResponse.ok) {
      const details = await mailResponse.text();
      console.error("Resend error:", details);
      return jsonResponse({ message: "O status foi atualizado, mas o provedor de e-mail recusou o envio." }, 502);
    }

    return jsonResponse({ sent: true, recipient: target.email });
  } catch (error) {
    console.error("notify-user-approval error:", error);
    return jsonResponse({ message: "Falha ao processar a notificação." }, 500);
  }
});
