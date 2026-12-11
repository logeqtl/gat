import { createClient } from "npm:@supabase/supabase-js@2.120.0";

const SPREADSHEET_ID = "1Rn5AA5RiygPI3qNsCX0QMjDghoLk6nDMEMG9Jz8-3W8";
const ALLOWED_ORIGIN = "https://logeqtl.github.io";
const MAX_COLUMNS = "ZZ";

const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json"
};

type Header = { name: string; normalized: string; index: number; column: string };
type HeaderMap = { headers: Header[]; byName: Map<string, Header>; duplicates: string[]; blankColumns: string[] };

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

function base64Url(value: string | Uint8Array): string {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function pemToBytes(pem: string): Uint8Array {
  const base64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");
  const binary = atob(base64);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function googleAccessToken(serviceAccount: Record<string, string>): Promise<string> {
  const tokenUri = serviceAccount.token_uri || "https://oauth2.googleapis.com/token";
  const now = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64Url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/spreadsheets",
    aud: tokenUri,
    iat: now,
    exp: now + 3600
  }));
  const unsigned = header + "." + claims;
  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    pemToBytes(serviceAccount.private_key.replace(/\\n/g, "\n")),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, new TextEncoder().encode(unsigned))
  );
  const assertion = unsigned + "." + base64Url(signature);
  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion
    })
  });
  const result = await response.json();
  if (!response.ok || !result.access_token) {
    console.error("Google OAuth error:", result.error || response.status);
    throw new Error("Não foi possível autenticar a conta técnica do Google.");
  }
  return result.access_token as string;
}

function columnLetter(index: number): string {
  let value = index + 1;
  let result = "";
  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }
  return result;
}

function normalizeHeader(value: string): string {
  return value.normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function makeHeaderMap(values: unknown[]): HeaderMap {
  const headers: Header[] = [];
  const byName = new Map<string, Header>();
  const columnsByName = new Map<string, string[]>();
  const blankColumns: string[] = [];

  values.forEach((raw, index) => {
    const name = String(raw ?? "").trim();
    const normalized = normalizeHeader(name);
    const column = columnLetter(index);
    if (!normalized) {
      blankColumns.push(column);
      return;
    }
    const header = { name, normalized, index, column };
    headers.push(header);
    if (!byName.has(normalized)) byName.set(normalized, header);
    columnsByName.set(normalized, [...(columnsByName.get(normalized) || []), column]);
  });

  const duplicates = [...columnsByName.entries()]
    .filter(([, columns]) => columns.length > 1)
    .map(([name, columns]) => name + " (" + columns.join(", ") + ")");

  return { headers, byName, duplicates, blankColumns };
}

function quoteSheet(name: string): string {
  return "'" + name.replace(/'/g, "''") + "'";
}

async function googleJson(url: string, token: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      ...(init.headers || {})
    }
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error?.message || "Erro ao consultar Google Sheets.");
    (error as any).status = response.status;
    (error as any).googleStatus = data.error?.status;
    throw error;
  }
  return data;
}

async function getSheetMetadata(baseUrl: string, token: string) {
  const metadata = await googleJson(
    baseUrl + "?fields=" + encodeURIComponent("properties.title,sheets.properties(sheetId,title,index,gridProperties(rowCount,columnCount))"),
    token
  );
  const sheets = (metadata.sheets || []).sort(
    (a: any, b: any) => (a.properties.index ?? 0) - (b.properties.index ?? 0)
  );
  return { metadata, sheets };
}

function resolveSheet(sheets: any[], name: string) {
  return sheets.find((sheet) => sheet.properties.title === name);
}

function rejectDuplicateHeaders(map: HeaderMap) {
  if (map.duplicates.length) {
    throw new Error("Cabeçalhos duplicados após normalização: " + map.duplicates.join("; "));
  }
}

function valuesToRecord(values: unknown[], map: HeaderMap, rowNumber: number) {
  const record: Record<string, unknown> = { __row_number: rowNumber };
  const unmapped: Array<{ column: string; value: unknown }> = [];
  for (let index = 0; index < Math.max(values.length, map.headers.length ? map.headers[map.headers.length - 1].index + 1 : 0); index++) {
    const value = values[index] ?? "";
    const header = map.headers.find((item) => item.index === index);
    if (header) record[header.name] = value;
    else if (value !== "") unmapped.push({ column: columnLetter(index), value });
  }
  if (unmapped.length) record.__unmapped_cells = unmapped;
  return record;
}

function comparable(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return reply({ message: "Método não permitido." }, 405);
  if (request.headers.get("Origin") && request.headers.get("Origin") !== ALLOWED_ORIGIN) {
    return reply({ message: "Origem não autorizada." }, 403);
  }

  try {
    const authorization = request.headers.get("Authorization") || "";
    const accessToken = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    if (!accessToken) return reply({ message: "Sessão obrigatória." }, 401);

    const url = Deno.env.get("SUPABASE_URL");
    const publishableKeys = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
    const secretKeys = Deno.env.get("SUPABASE_SECRET_KEYS");
    const publishable = publishableKeys ? JSON.parse(publishableKeys).default : Deno.env.get("SUPABASE_ANON_KEY");
    const secret = secretKeys ? JSON.parse(secretKeys).default : Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !publishable || !secret) throw new Error("Configuração interna do Supabase incompleta.");

    const userClient = createClient(url, publishable, {
      global: { headers: { Authorization: "Bearer " + accessToken } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    const { data: userData, error: userError } = await userClient.auth.getUser(accessToken);
    if (userError || !userData.user) return reply({ message: "Sessão inválida ou expirada." }, 401);

    const adminClient = createClient(url, secret, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
    });
    const { data: profile, error: profileError } = await adminClient
      .from("profiles")
      .select("role, approval_status")
      .eq("id", userData.user.id)
      .maybeSingle();

    if (profileError || !profile || profile.approval_status !== "approved") {
      return reply({ message: "Usuário não aprovado ou perfil indisponível." }, 403);
    }

    const body = await request.json();
    const action = String(body.action || "");
    const rawServiceAccount = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!rawServiceAccount) throw new Error("Secret GOOGLE_SERVICE_ACCOUNT_JSON não encontrado.");
    const serviceAccount = JSON.parse(rawServiceAccount);
    if (!serviceAccount.client_email || !serviceAccount.private_key) {
      throw new Error("O JSON da conta técnica não contém client_email/private_key.");
    }

    const googleToken = await googleAccessToken(serviceAccount);
    const baseUrl = "https://sheets.googleapis.com/v4/spreadsheets/" + SPREADSHEET_ID;
    const { metadata, sheets } = await getSheetMetadata(baseUrl, googleToken);

    if (action === "inspect") {
      if (profile.role !== "admin") return reply({ message: "Somente o administrador pode inspecionar a estrutura completa." }, 403);

      const ranges = sheets.map((sheet: any) => quoteSheet(sheet.properties.title) + "!A1:ZZ1");
      let valueRanges: any[] = [];
      if (ranges.length) {
        const query = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });
        ranges.forEach((range) => query.append("ranges", range));
        const data = await googleJson(baseUrl + "/values:batchGet?" + query.toString(), googleToken);
        valueRanges = data.valueRanges || [];
      }

      const result = sheets.map((sheet: any, index: number) => {
        const headerValues = valueRanges[index]?.values?.[0] || [];
        const map = makeHeaderMap(headerValues);
        return {
          sheet_id: sheet.properties.sheetId,
          sheet_name: sheet.properties.title,
          headers: map.headers.map((header) => ({
            name: header.name,
            normalized_name: header.normalized,
            current_column: header.column
          })),
          blank_header_columns: map.blankColumns,
          duplicate_headers: map.duplicates,
          row_capacity: sheet.properties.gridProperties?.rowCount ?? null,
          column_capacity: sheet.properties.gridProperties?.columnCount ?? null
        };
      });

      return reply({
        connected: true,
        spreadsheet_name: metadata.properties?.title || null,
        spreadsheet_id: SPREADSHEET_ID,
        sheet_count: result.length,
        sheets: result,
        rule: "Cabeçalhos são resolvidos pelo nome normalizado. A posição atual serve apenas para localizar a célula na chamada ao Google."
      });
    }

    const sheetName = String(body.sheet_name || "").trim();
    if (!sheetName) return reply({ message: "Informe sheet_name." }, 400);
    const sheet = resolveSheet(sheets, sheetName);
    if (!sheet) return reply({ message: "Aba não encontrada: " + sheetName }, 404);
    const sheetTitle = quoteSheet(sheetName);

    if (action === "read") {
      const startRow = Math.max(2, Math.floor(Number(body.start_row) || 2));
      const pageSize = Math.min(500, Math.max(1, Math.floor(Number(body.page_size) || 100)));
      const endRow = startRow + pageSize - 1;
      const query = new URLSearchParams({ majorDimension: "ROWS", valueRenderOption: "FORMATTED_VALUE" });
      query.append("ranges", sheetTitle + "!A1:" + MAX_COLUMNS + "1");
      query.append("ranges", sheetTitle + "!A" + startRow + ":" + MAX_COLUMNS + endRow);
      const data = await googleJson(baseUrl + "/values:batchGet?" + query.toString(), googleToken);
      const headerValues = data.valueRanges?.[0]?.values?.[0] || [];
      const map = makeHeaderMap(headerValues);
      rejectDuplicateHeaders(map);
      const rows = data.valueRanges?.[1]?.values || [];
      const records = rows.map((values: unknown[], index: number) => valuesToRecord(values, map, startRow + index));
      return reply({
        sheet_name: sheetName,
        headers: map.headers.map((header) => header.name),
        blank_header_columns: map.blankColumns,
        records,
        start_row: startRow,
        next_start_row: rows.length === pageSize ? endRow + 1 : null
      });
    }

    if (action === "append") {
      const record = body.record;
      if (!record || typeof record !== "object" || Array.isArray(record) || !Object.keys(record).length) {
        return reply({ message: "Informe record com os campos a inserir, usando os nomes dos cabeçalhos." }, 400);
      }

      const headerData = await googleJson(
        baseUrl + "/values/" + encodeURIComponent(sheetTitle + "!A1:" + MAX_COLUMNS + "1") + "?valueRenderOption=FORMATTED_VALUE",
        googleToken
      );
      const map = makeHeaderMap(headerData.values?.[0] || []);
      rejectDuplicateHeaders(map);

      const keyHeader = map.byName.get(normalizeHeader("CHAVE"));
      if (!keyHeader) return reply({ message: "O cabeçalho CHAVE não foi encontrado na aba." }, 400);

      const valuesByHeader = new Map<string, unknown>();
      for (const [field, value] of Object.entries(record)) {
        const normalized = normalizeHeader(field);
        const header = map.byName.get(normalized);
        if (!header) return reply({ message: "Cabeçalho não encontrado: " + field }, 400);
        if (value !== null && !["string", "number", "boolean"].includes(typeof value)) {
          return reply({ message: "Valores devem ser texto, número, booleano ou null." }, 400);
        }
        if (valuesByHeader.has(normalized)) return reply({ message: "O registro contém o mesmo cabeçalho mais de uma vez: " + field }, 400);
        valuesByHeader.set(normalized, value ?? "");
      }

      const keyValue = valuesByHeader.get(normalizeHeader("CHAVE"));
      if (keyValue === undefined || comparable(keyValue).trim() === "") {
        return reply({ message: "Informe um valor não vazio para CHAVE." }, 400);
      }

      const existingRange = encodeURIComponent(sheetTitle + "!" + keyHeader.column + "2:" + keyHeader.column);
      const existingData = await googleJson(
        baseUrl + "/values/" + existingRange + "?valueRenderOption=FORMATTED_VALUE",
        googleToken
      );
      const duplicate = (existingData.values || []).some(
        (row: unknown[]) => comparable(row[0]) === comparable(keyValue)
      );
      if (duplicate) return reply({ message: "Já existe um registro com esta CHAVE. A inclusão foi bloqueada." }, 409);

      const lastIndex = map.headers.reduce((max, header) => Math.max(max, header.index), -1);
      const rowValues = Array(lastIndex + 1).fill("");
      for (const header of map.headers) {
        if (valuesByHeader.has(header.normalized)) {
          rowValues[header.index] = valuesByHeader.get(header.normalized);
        }
      }

      const appendUrl = baseUrl + "/values/" +
        encodeURIComponent(sheetTitle + "!A:" + MAX_COLUMNS) +
        ":append?valueInputOption=RAW&insertDataOption=INSERT_ROWS";
      const appended = await googleJson(appendUrl, googleToken, {
        method: "POST",
        body: JSON.stringify({ majorDimension: "ROWS", values: [rowValues] })
      });

      const { error: auditError } = await adminClient.from("sheet_audit_log").insert({
        actor_id: userData.user.id,
        sheet_name: sheetName,
        operation: "INSERT",
        match_header: keyHeader.name,
        match_value: comparable(keyValue),
        before_values: {},
        after_values: Object.fromEntries(
          [...valuesByHeader.entries()].map(([normalized, value]) => [map.byName.get(normalized)!.name, value])
        )
      });

      return reply({
        inserted: true,
        sheet_name: sheetName,
        match_header: keyHeader.name,
        match_value: comparable(keyValue),
        updated_range: appended.updates?.updatedRange || null,
        audit_recorded: !auditError,
        audit_warning: auditError?.message || null
      }, 201);
    }

    if (action === "update") {
      const match = body.match;
      const changes = body.changes;
      const expected = body.expected;
      if (!match || typeof match.header !== "string" || match.value === undefined) {
        return reply({ message: "Informe match.header e match.value." }, 400);
      }
      if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length) {
        return reply({ message: "Informe changes com ao menos um campo." }, 400);
      }
      if (!expected || typeof expected !== "object" || Array.isArray(expected)) {
        return reply({ message: "Informe expected com os valores atuais dos campos que serão alterados. Isso evita sobrescrever edições recentes de outro usuário." }, 428);
      }

      const headerData = await googleJson(
        baseUrl + "/values/" + encodeURIComponent(sheetTitle + "!A1:" + MAX_COLUMNS + "1") + "?valueRenderOption=FORMATTED_VALUE",
        googleToken
      );
      const map = makeHeaderMap(headerData.values?.[0] || []);
      rejectDuplicateHeaders(map);

      const key = normalizeHeader(match.header);
      if (key !== normalizeHeader("CHAVE")) {
        return reply({ message: "A identificação de registros deve utilizar o cabeçalho CHAVE." }, 400);
      }
      const keyHeader = map.byName.get(key);
      if (!keyHeader) return reply({ message: "Cabeçalho identificador não encontrado: " + match.header }, 400);

      const keyRange = encodeURIComponent(sheetTitle + "!" + keyHeader.column + "2:" + keyHeader.column);
      const keyData = await googleJson(baseUrl + "/values/" + keyRange + "?valueRenderOption=FORMATTED_VALUE", googleToken);
      const keyValues = keyData.values || [];
      const matches: number[] = [];
      keyValues.forEach((row: unknown[], index: number) => {
        if (comparable(row[0]) === comparable(match.value)) matches.push(index + 2);
      });

      if (matches.length === 0) return reply({ message: "Nenhum registro encontrado para o identificador informado." }, 404);
      if (matches.length > 1) return reply({ message: "O identificador não é único. A alteração foi bloqueada para evitar modificar a linha errada.", matches: matches.length }, 409);

      const rowNumber = matches[0];
      const rowRange = encodeURIComponent(sheetTitle + "!A" + rowNumber + ":" + MAX_COLUMNS + rowNumber);
      const rowData = await googleJson(baseUrl + "/values/" + rowRange + "?valueRenderOption=FORMATTED_VALUE", googleToken);
      const currentRow = rowData.values?.[0] || [];
      const expectedNormalized = new Map<string, unknown>();
      for (const [field, value] of Object.entries(expected)) expectedNormalized.set(normalizeHeader(field), value);

      const updateData: Array<{ range: string; values: unknown[][] }> = [];
      const beforeValues: Record<string, unknown> = {};
      const afterValues: Record<string, unknown> = {};

      for (const [field, newValue] of Object.entries(changes)) {
        if (newValue !== null && !["string", "number", "boolean"].includes(typeof newValue)) {
          return reply({ message: "Valores devem ser texto, número, booleano ou null." }, 400);
        }
        const normalized = normalizeHeader(field);
        const header = map.byName.get(normalized);
        if (!header) return reply({ message: "Cabeçalho não encontrado: " + field }, 400);
        if (normalized === key) return reply({ message: "O campo identificador não pode ser alterado nesta operação." }, 400);
        if (!expectedNormalized.has(normalized)) return reply({ message: "Falta o valor esperado para o campo " + field + "." }, 428);

        const oldValue = currentRow[header.index] ?? "";
        const expectedValue = expectedNormalized.get(normalized);
        if (comparable(oldValue) !== comparable(expectedValue)) {
          return reply({
            message: "O registro foi alterado por outro usuário. Atualize a consulta antes de tentar novamente.",
            conflict_field: header.name,
            current_value: oldValue
          }, 409);
        }

        beforeValues[header.name] = oldValue;
        afterValues[header.name] = newValue ?? "";
        updateData.push({
          range: sheetTitle + "!" + header.column + rowNumber,
          values: [[newValue ?? ""]]
        });
      }

      await googleJson(baseUrl + "/values:batchUpdate", googleToken, {
        method: "POST",
        body: JSON.stringify({ valueInputOption: "RAW", data: updateData })
      });

      const { error: auditError } = await adminClient.from("sheet_audit_log").insert({
        actor_id: userData.user.id,
        sheet_name: sheetName,
        operation: "UPDATE",
        match_header: keyHeader.name,
        match_value: comparable(match.value),
        before_values: beforeValues,
        after_values: afterValues
      });

      return reply({
        updated: true,
        sheet_name: sheetName,
        match_header: keyHeader.name,
        match_value: comparable(match.value),
        changed_fields: Object.keys(afterValues),
        audit_recorded: !auditError,
        audit_warning: auditError?.message || null
      });
    }

    return reply({ message: "Ação inválida. Use inspect, read ou update." }, 400);
  } catch (error) {
    console.error("sheets-api error:", error);
    const status = (error as any).status === 403 ? 403 : 500;
    const googleStatus = (error as any).googleStatus;
    if (googleStatus === "PERMISSION_DENIED") {
      return reply({ message: "A conta técnica não tem permissão para acessar a planilha. Confira o compartilhamento com client_email da Service Account." }, 403);
    }
    return reply({ message: error instanceof Error ? error.message : "Falha na API da planilha." }, status);
  }
});
