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

let cachedGoogleAccessToken: { token: string; expiresAt: number } | null = null;
let cachedRuleConfig: { value: any; expiresAt: number } | null = null;

const RULES_URL = "https://raw.githubusercontent.com/logeqtl/gat/main/regras/forms.json";

async function loadRuleConfig(): Promise<any> {
  if (cachedRuleConfig && cachedRuleConfig.expiresAt > Date.now()) return cachedRuleConfig.value;
  const response = await fetch(RULES_URL, { headers: { "Cache-Control": "no-cache" } });
  if (!response.ok) throw new Error("Não foi possível carregar regras/forms.json do GitHub.");
  const config = await response.json();
  if (!config || !Array.isArray(config.rules)) throw new Error("O arquivo regras/forms.json tem uma estrutura inválida.");
  cachedRuleConfig = { value: config, expiresAt: Date.now() + 30_000 };
  return config;
}

function normalizeValue(value: unknown): string {
  return comparable(value).normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toUpperCase();
}

function numericValue(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (value === null || value === undefined || value === "") return 0;
  const text = String(value).trim();
  if (!text) return 0;
  let normalized = text.replace(/\s/g, "");
  if (normalized.includes(",") && normalized.includes(".")) {
    normalized = normalized.lastIndexOf(",") > normalized.lastIndexOf(".")
      ? normalized.replace(/\./g, "").replace(",", ".")
      : normalized.replace(/,/g, "");
  } else if (normalized.includes(",")) {
    normalized = normalized.replace(",", ".");
  } else if (/^-?\d{1,3}(\.\d{3})+$/.test(normalized)) {
    normalized = normalized.replace(/\./g, "");
  }
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function googleAccessToken(serviceAccount: Record<string, string>): Promise<string> {
  if (cachedGoogleAccessToken && cachedGoogleAccessToken.expiresAt > Date.now() + 60_000) {
    return cachedGoogleAccessToken.token;
  }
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
  const token = result.access_token as string;
  cachedGoogleAccessToken = {
    token,
    expiresAt: Date.now() + (Number(result.expires_in) || 3600) * 1000
  };
  return token;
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

    // Sincronização técnica do estoque, autenticada por segredo próprio.
    const body = await request.json();
    const action = String(body.action || "");

    if (action === "sync_stock") {
      const configuredToken = Deno.env.get("GAT_SHEETS_SYNC_TOKEN") || "";
      const suppliedToken = request.headers.get("x-gat-sync-token") || "";
      if (!configuredToken || suppliedToken.length < 32 || suppliedToken !== configuredToken) {
        return reply({ message: "Token técnico ausente ou inválido." }, 401);
      }

      const sheetName = String(body.sheet_name || "").trim();
      if (sheetName !== "ESTOQUE GERAL") {
        return reply({ message: "A sincronização está limitada à aba ESTOQUE GERAL." }, 400);
      }

      const values = body.values;
      if (!Array.isArray(values) || values.length < 1 || values.length > 50000) {
        return reply({ message: "Informe entre 1 e 50000 linhas de dados, sem cabeçalho." }, 400);
      }
      if (Number(body.row_count) !== values.length) {
        return reply({ message: "row_count não corresponde à quantidade de linhas recebidas." }, 400);
      }

      const normalizedRows: unknown[][] = [];
      for (const row of values) {
        if (!Array.isArray(row) || row.length > 26) {
          return reply({ message: "Cada linha deve conter no máximo 26 colunas (A:Z)." }, 400);
        }
        const normalized = Array(26).fill("");
        for (let index = 0; index < row.length; index++) {
          const value = row[index];
          if (value !== null && !["string", "number", "boolean"].includes(typeof value)) {
            return reply({ message: "Há um valor inválido no arquivo. Use texto, número ou booleano." }, 400);
          }
          normalized[index] = value ?? "";
        }
        normalizedRows.push(normalized);
      }

      const rawServiceAccount = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
      if (!rawServiceAccount) throw new Error("Secret GOOGLE_SERVICE_ACCOUNT_JSON não encontrado.");
      const serviceAccount = JSON.parse(rawServiceAccount);
      if (!serviceAccount.client_email || !serviceAccount.private_key) {
        throw new Error("O JSON da conta técnica não contém client_email/private_key.");
      }

      const googleToken = await googleAccessToken(serviceAccount);
      const baseUrl = "https://sheets.googleapis.com/v4/spreadsheets/" + SPREADSHEET_ID;
      const { sheets } = await getSheetMetadata(baseUrl, googleToken);
      const target = resolveSheet(sheets, sheetName);
      if (!target) return reply({ message: "Aba não encontrada: " + sheetName }, 404);

      const title = quoteSheet(sheetName);
      const clearUrl = baseUrl + "/values/" + encodeURIComponent(title + "!A2:Z") + ":clear";
      await googleJson(clearUrl, googleToken, {
        method: "POST",
        body: JSON.stringify({})
      });

      const endRow = normalizedRows.length + 1;
      const writeRange = title + "!A2:Z" + endRow;
      const timestampRange = title + "!AA2";
      const updatedAt = new Intl.DateTimeFormat("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
      }).format(new Date());

      // Grava os dados A:Z e o carimbo de atualização AA2 em uma única operação.
      const written = await googleJson(baseUrl + "/values:batchUpdate?valueInputOption=RAW", googleToken, {
        method: "POST",
        body: JSON.stringify({
          data: [
            { range: writeRange, majorDimension: "ROWS", values: normalizedRows },
            { range: timestampRange, majorDimension: "ROWS", values: [[updatedAt]] }
          ]
        })
      });

      return reply({
        success: true,
        updated: true,
        sheet_name: sheetName,
        cleared_range: title + "!A2:Z",
        updated_range: written.responses?.[0]?.updatedRange || writeRange,
        updated_timestamp_range: timestampRange,
        updated_at: updatedAt,
        updated_rows: normalizedRows.length,
        updated_columns: 26,
        header_preserved: true,
        source: "TEMP.xlsx",
        message: "Conteúdo antigo removido a partir de A2, novos dados gravados e AA2 atualizado com data e horário."
      });
    }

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
      .select("role, approval_status, is_blocked")
      .eq("id", userData.user.id)
      .maybeSingle();

    if (profileError || !profile || profile.approval_status !== "approved") {
      return reply({ message: "Usuário não aprovado ou perfil indisponível." }, 403);
    }
    if (profile.is_blocked) {
      return reply({ message: "Acesso bloqueado pelo administrador do GAT." }, 403);
    }

    const rawServiceAccount = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
    if (!rawServiceAccount) throw new Error("Secret GOOGLE_SERVICE_ACCOUNT_JSON não encontrado.");
    const serviceAccount = JSON.parse(rawServiceAccount);
    if (!serviceAccount.client_email || !serviceAccount.private_key) {
      throw new Error("O JSON da conta técnica não contém client_email/private_key.");
    }

    const googleToken = await googleAccessToken(serviceAccount);
    const baseUrl = "https://sheets.googleapis.com/v4/spreadsheets/" + SPREADSHEET_ID;

    if (action === "stock_general") {
      const stockSheetName = "ESTOQUE GERAL";
      const query = new URLSearchParams({
        majorDimension: "ROWS",
        valueRenderOption: "FORMATTED_VALUE"
      });
      query.append("ranges", quoteSheet(stockSheetName) + "!A1:Z1");
      query.append("ranges", quoteSheet(stockSheetName) + "!A2:Z");
      query.append("ranges", quoteSheet(stockSheetName) + "!AA2");

      // Uma única chamada batchGet traz cabeçalhos, linhas e data de atualização.
      const data = await googleJson(baseUrl + "/values:batchGet?" + query.toString(), googleToken);
      const headerValues = data.valueRanges?.[0]?.values?.[0] || [];
      const map = makeHeaderMap(headerValues);
      rejectDuplicateHeaders(map);
      const sourceRows: unknown[][] = data.valueRanges?.[1]?.values || [];
      const records = sourceRows
        .map((values: unknown[], index: number) => valuesToRecord(values, map, index + 2))
        .filter((record: Record<string, unknown>) =>
          map.headers.some((header) => comparable(record[header.name]).trim() !== "")
        );

      return reply({
        sheet_name: stockSheetName,
        headers: map.headers.map((header) => header.name),
        blank_header_columns: map.blankColumns,
        records,
        record_count: records.length,
        updated_at: data.valueRanges?.[2]?.values?.[0]?.[0] ?? "",
        updated_at_cell: "AA2",
        source_columns: "A:Z",
        loading_mode: "single-batch-read"
      });
    }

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

    if (action === "materials") {
      const ruleConfig = await loadRuleConfig();
      const rules: any[] = ruleConfig.rules;
      const targetSheetName = "GAT";
      const sourceSheetNames = [...new Set([
        targetSheetName,
        ...rules
          .filter((rule) => rule.operation === "sum_by_conditions")
          .map((rule) => String(rule.source?.sheet || "").trim())
      ])];

      const sheetMaps = new Map<string, HeaderMap>();
      const headerRanges: string[] = [];
      for (const name of sourceSheetNames) {
        const sourceSheet = resolveSheet(sheets, name);
        if (!sourceSheet) return reply({ message: "Aba necessária para as regras não encontrada: " + name }, 404);
        headerRanges.push(quoteSheet(name) + "!A1:" + MAX_COLUMNS + "1");
      }

      const headerQuery = new URLSearchParams({
        majorDimension: "ROWS",
        valueRenderOption: "FORMATTED_VALUE"
      });
      headerRanges.forEach((range) => headerQuery.append("ranges", range));
      const headerResult = await googleJson(
        baseUrl + "/values:batchGet?" + headerQuery.toString(),
        googleToken
      );

      sourceSheetNames.forEach((name, index) => {
        const headerValues = headerResult.valueRanges?.[index]?.values?.[0] || [];
        const map = makeHeaderMap(headerValues);
        rejectDuplicateHeaders(map);
        sheetMaps.set(name, map);
      });

      const gatMap = sheetMaps.get(targetSheetName);
      if (!gatMap) throw new Error("Não foi possível ler os cabeçalhos da aba GAT.");

      const dataRanges: string[] = [];
      const dataSpecs: Array<{ key: string; sheet: string; header: string; column: string; kind: "source" | "gat" }> = [];
      const gatDataSpecs: Array<{ key: string; header: string }> = [];
      const addDataSpec = (sheetName: string, headerName: string, kind: "source" | "gat" = "source") => {
        const map = sheetMaps.get(sheetName);
        if (!map) throw new Error("Aba não carregada: " + sheetName);
        const header = map.byName.get(normalizeHeader(headerName));
        if (!header) throw new Error("Cabeçalho '" + headerName + "' não encontrado na aba '" + sheetName + "'.");
        const key = sheetName + "::" + header.normalized;
        if (!dataSpecs.some((spec) => spec.key === key)) {
          dataSpecs.push({ key, sheet: sheetName, header: header.name, column: header.column, kind });
          dataRanges.push(quoteSheet(sheetName) + "!" + header.column + "2:" + header.column);
        }
        if (kind === "gat" && !gatDataSpecs.some((spec) => spec.key === key)) {
          gatDataSpecs.push({ key, header: header.name });
        }
        return key;
      };

      const compiledRules: any[] = [];
      for (const rule of rules) {
        const targetSheet = String(rule.target?.sheet || "");
        const targetHeaderName = String(rule.target?.header || "");
        if (targetSheet !== targetSheetName) {
          throw new Error("A regra " + rule.id + " aponta para uma aba de destino não suportada nesta tela: " + targetSheet);
        }
        const targetHeader = gatMap.byName.get(normalizeHeader(targetHeaderName));
        if (!targetHeader) {
          throw new Error("Cabeçalho de destino '" + targetHeaderName + "' não encontrado na aba GAT (regra " + rule.id + ").");
        }

        if (rule.operation === "sum_by_conditions") {
          const sourceSheet = String(rule.source?.sheet || "");
          const sumHeader = String(rule.source?.sum_header || "");
          const sumKey = addDataSpec(sourceSheet, sumHeader);
          const joins: any[] = [];
          const filters: any[] = [];
          for (const condition of (rule.conditions || [])) {
            const sourceHeader = String(condition.source_header || "");
            const sourceKey = addDataSpec(sourceSheet, sourceHeader);
            if (condition.operator === "equals_current_row_value") {
              if (String(condition.current_row?.sheet || "") !== targetSheetName) {
                throw new Error("A regra " + rule.id + " referencia uma aba de comparação inválida.");
              }
              const currentHeader = gatMap.byName.get(normalizeHeader(String(condition.current_row?.header || "")));
              if (!currentHeader) {
                throw new Error("Cabeçalho de comparação '" + condition.current_row?.header + "' não encontrado na aba GAT.");
              }
              joins.push({ sourceKey, currentHeader: currentHeader.name });
            } else {
              if (!["equals", "not_equals", "starts_with"].includes(condition.operator)) {
                throw new Error("Operador não suportado na regra " + rule.id + ": " + condition.operator);
              }
              filters.push({
                sourceKey,
                operator: condition.operator,
                expected: normalizeValue(condition.value)
              });
            }
          }
          if (!joins.length) throw new Error("A regra " + rule.id + " não possui campo de correspondência com a linha atual.");
          compiledRules.push({
            id: rule.id,
            operation: rule.operation,
            targetHeader: targetHeader.name,
            sumKey,
            joins,
            filters,
            emptySumAs: Number(rule.empty_sum_as ?? 0)
          });
        } else if (rule.operation === "sum_current_row_headers") {
          const fields = (rule.fields || []).map((field: string) => {
            const header = gatMap.byName.get(normalizeHeader(field));
            if (!header) throw new Error("Cabeçalho '" + field + "' não encontrado na aba GAT (regra " + rule.id + ").");
            return header.name;
          });
          compiledRules.push({
            id: rule.id,
            operation: rule.operation,
            targetHeader: targetHeader.name,
            fields,
            emptySumAs: Number(rule.empty_sum_as ?? 0)
          });
        } else {
          throw new Error("Operação não suportada na regra " + rule.id + ": " + rule.operation);
        }
      }

      const displayColumns = (ruleConfig.display_columns || []).map((name: string) => {
        const header = gatMap.byName.get(normalizeHeader(String(name)));
        if (!header) throw new Error("Cabeçalho de exibição '" + name + "' não encontrado na aba GAT.");
        return header.name;
      });
      if (!displayColumns.length) throw new Error("O arquivo regras/forms.json não define display_columns.");

      // Read only visible GAT columns plus columns needed internally by the rules.
      for (const rule of rules) {
        for (const condition of (rule.conditions || [])) {
          if (condition.operator === "equals_current_row_value") {
            addDataSpec(targetSheetName, String(condition.current_row?.header || ""), "gat");
          }
        }
        for (const field of (rule.fields || [])) {
          addDataSpec(targetSheetName, String(field), "gat");
        }
      }
      for (const name of displayColumns) addDataSpec(targetSheetName, name, "gat");

      // Optional source description used to identify each partner in the hover details.
      // This column can be added later without blocking the MATERIAIS consultation.
      const partnerRuleForDetails = compiledRules.find(
        (rule) => normalizeHeader(rule.targetHeader) === normalizeHeader("PARCEIRAS") &&
          rule.operation === "sum_by_conditions"
      );
      const partnerSumSpec = partnerRuleForDetails
        ? dataSpecs.find((spec) => spec.key === partnerRuleForDetails.sumKey)
        : null;
      const partnerSourceSheet = partnerSumSpec?.sheet || "";
      const partnerSourceMap = partnerSourceSheet ? sheetMaps.get(partnerSourceSheet) : null;
      const partnerDescriptionHeader = partnerSourceMap?.byName.get(normalizeHeader("DESCRICAO DEP."));
      const partnerDescriptionKey = partnerDescriptionHeader
        ? addDataSpec(partnerSourceSheet, partnerDescriptionHeader.name)
        : null;

      const dataQuery = new URLSearchParams({
        majorDimension: "ROWS",
        valueRenderOption: "UNFORMATTED_VALUE"
      });
      dataRanges.forEach((range) => dataQuery.append("ranges", range));
      const dataResult = await googleJson(
        baseUrl + "/values:batchGet?" + dataQuery.toString(),
        googleToken
      );

      const dataValues = new Map<string, unknown[][]>();
      dataSpecs.forEach((spec, index) => {
        dataValues.set(spec.key, dataResult.valueRanges?.[index]?.values || []);
      });

      const sourceRows = new Map<string, unknown[][]>();
      const gatColumnValues = new Map<string, unknown[][]>();
      dataSpecs.forEach((spec) => {
        if (spec.kind === "source") sourceRows.set(spec.key, dataValues.get(spec.key) || []);
        else gatColumnValues.set(spec.key, dataValues.get(spec.key) || []);
      });

      const displayHeaders = displayColumns.map((name: string) => gatMap.byName.get(normalizeHeader(name))!);
      const gatRowCount = Math.max(
        0,
        ...displayHeaders.map((header: Header) =>
          (gatColumnValues.get(targetSheetName + "::" + header.normalized) || []).length
        )
      );

      const records: Array<Record<string, unknown>> = [];
      for (let rowIndex = 0; rowIndex < gatRowCount; rowIndex++) {
        const record: Record<string, unknown> = { __row_number: rowIndex + 2 };
        for (const spec of gatDataSpecs) {
          record[spec.header] = gatColumnValues.get(spec.key)?.[rowIndex]?.[0] ?? "";
        }
        if (displayHeaders.some((header: Header) => String(record[header.name] ?? "").trim() !== "")) {
          records.push(record);
        }
      }

      const getSourceCell = (key: string, rowIndex: number) =>
        sourceRows.get(key)?.[rowIndex]?.[0] ?? "";

      for (const rule of compiledRules) {
        if (rule.operation === "sum_by_conditions") {
          const aggregates = new Map<string, number>();
          const relevantKeys = [
            rule.sumKey,
            ...rule.joins.map((join: any) => join.sourceKey),
            ...rule.filters.map((filter: any) => filter.sourceKey)
          ];
          const sourceLength = Math.max(0, ...relevantKeys.map((key: string) => sourceRows.get(key)?.length || 0));

          for (let rowIndex = 0; rowIndex < sourceLength; rowIndex++) {
            let matches = true;
            for (const filter of rule.filters) {
              const actual = normalizeValue(getSourceCell(filter.sourceKey, rowIndex));
              if (filter.operator === "equals" && actual !== filter.expected) matches = false;
              else if (filter.operator === "not_equals" && actual === filter.expected) matches = false;
              else if (filter.operator === "starts_with" && !actual.startsWith(filter.expected)) matches = false;
              if (!matches) break;
            }
            if (!matches) continue;

            const joinValues = rule.joins.map(
              (join: any) => normalizeValue(getSourceCell(join.sourceKey, rowIndex))
            );
            if (joinValues.some((value: string) => value === "")) continue;
            const joinKey = JSON.stringify(joinValues);
            const currentSum = numericValue(getSourceCell(rule.sumKey, rowIndex));
            aggregates.set(joinKey, (aggregates.get(joinKey) || 0) + currentSum);
          }

          for (const record of records) {
            const joinValues = rule.joins.map(
              (join: any) => normalizeValue(record[join.currentHeader])
            );
            const joinKey = JSON.stringify(joinValues);
            record[rule.targetHeader] = joinValues.every((value: string) => value !== "")
              ? (aggregates.get(joinKey) ?? rule.emptySumAs)
              : rule.emptySumAs;
          }
        } else if (rule.operation === "sum_current_row_headers") {
          for (const record of records) {
            record[rule.targetHeader] = rule.fields.reduce(
              (total: number, field: string) => total + numericValue(record[field]),
              0
            );
          }
        }
      }

      // Prepare source-level breakdowns for the hover windows.
      // They follow the same conditions and material joins as the CD and PARCEIRO totals.
      const cdRuleForDetails = compiledRules.find(
        (rule) => normalizeHeader(rule.targetHeader) === normalizeHeader("CD") &&
          rule.operation === "sum_by_conditions"
      );
      const partnerRuleForBreakdown = partnerRuleForDetails;

      const sourceHeaderKey = (sheetName: string, headerName: string) =>
        dataSpecs.find((spec) =>
          spec.kind === "source" &&
          spec.sheet === sheetName &&
          normalizeHeader(spec.header) === normalizeHeader(headerName)
        )?.key || null;

      const cdSourceSheet = cdRuleForDetails
        ? dataSpecs.find((spec) => spec.key === cdRuleForDetails.sumKey)?.sheet || ""
        : "";
      const cdDepositKey = cdSourceSheet ? sourceHeaderKey(cdSourceSheet, "DEPOSITO") : null;
      const partnerCenterKey = partnerSourceSheet ? sourceHeaderKey(partnerSourceSheet, "CENTRO") : null;
      const partnerDepositKey = partnerSourceSheet ? sourceHeaderKey(partnerSourceSheet, "DEPOSITO") : null;

      const detailJoinKey = (rule: any, rowIndex: number): string | null => {
        if (!rule) return null;
        for (const filter of rule.filters || []) {
          const actual = normalizeValue(getSourceCell(filter.sourceKey, rowIndex));
          if (filter.operator === "equals" && actual !== filter.expected) return null;
          if (filter.operator === "not_equals" && actual === filter.expected) return null;
          if (filter.operator === "starts_with" && !actual.startsWith(filter.expected)) return null;
        }
        const joinValues = (rule.joins || []).map(
          (join: any) => normalizeValue(getSourceCell(join.sourceKey, rowIndex))
        );
        if (!joinValues.length || joinValues.some((value: string) => value === "")) return null;
        return JSON.stringify(joinValues);
      };

      const cdDetailsByJoin = new Map<string, Map<string, { deposit: string; quantity: number }>>();
      const partnerDetailsByJoin = new Map<string, Map<string, {
        name: string;
        locations: Map<string, { center: string; deposit: string; quantity: number }>;
      }>>();

      const detailSourceLength = Math.max(0, ...[...sourceRows.values()].map((values) => values.length));
      for (let rowIndex = 0; rowIndex < detailSourceLength; rowIndex++) {
        if (cdRuleForDetails && cdDepositKey) {
          const joinKey = detailJoinKey(cdRuleForDetails, rowIndex);
          if (joinKey) {
            const deposit = comparable(getSourceCell(cdDepositKey, rowIndex)).trim() || "DEPÓSITO NÃO INFORMADO";
            const byDeposit = cdDetailsByJoin.get(joinKey) || new Map();
            const depositKey = normalizeValue(deposit);
            const current = byDeposit.get(depositKey) || { deposit, quantity: 0 };
            current.quantity += numericValue(getSourceCell(cdRuleForDetails.sumKey, rowIndex));
            byDeposit.set(depositKey, current);
            cdDetailsByJoin.set(joinKey, byDeposit);
          }
        }

        if (partnerRuleForBreakdown && partnerCenterKey && partnerDepositKey) {
          const joinKey = detailJoinKey(partnerRuleForBreakdown, rowIndex);
          if (joinKey) {
            const descriptionValue = partnerDescriptionKey
              ? comparable(getSourceCell(partnerDescriptionKey, rowIndex)).trim()
              : "";
            const partnerName = descriptionValue;
            const center = comparable(getSourceCell(partnerCenterKey, rowIndex)).trim() || "CENTRO NÃO INFORMADO";
            const deposit = comparable(getSourceCell(partnerDepositKey, rowIndex)).trim() || "DEPÓSITO NÃO INFORMADO";

            const byPartner = partnerDetailsByJoin.get(joinKey) || new Map();
            const partnerKey = normalizeValue(partnerName);
            const currentPartner = byPartner.get(partnerKey) || {
              name: partnerName,
              locations: new Map()
            };
            const locationKey = JSON.stringify([normalizeValue(center), normalizeValue(deposit)]);
            const currentLocation = currentPartner.locations.get(locationKey) || {
              center,
              deposit,
              quantity: 0
            };
            currentLocation.quantity += numericValue(getSourceCell(partnerRuleForBreakdown.sumKey, rowIndex));
            currentPartner.locations.set(locationKey, currentLocation);
            byPartner.set(partnerKey, currentPartner);
            partnerDetailsByJoin.set(joinKey, byPartner);
          }
        }
      }

      for (const record of records) {
        const cdJoinKey = cdRuleForDetails
          ? JSON.stringify(cdRuleForDetails.joins.map(
              (join: any) => normalizeValue(record[join.currentHeader])
            ))
          : "";
        const partnerJoinKey = partnerRuleForBreakdown
          ? JSON.stringify(partnerRuleForBreakdown.joins.map(
              (join: any) => normalizeValue(record[join.currentHeader])
            ))
          : "";

        record.__details = {
          cd: [...(cdDetailsByJoin.get(cdJoinKey)?.values() || [])]
            .filter((item) => item.quantity !== 0),
          partners: [...(partnerDetailsByJoin.get(partnerJoinKey)?.values() || [])]
            .map((partner) => ({
              name: partner.name,
              locations: [...partner.locations.values()].filter((item) => item.quantity !== 0)
            }))
            .filter((partner) => partner.locations.length > 0)
        };
      }

      return reply({
        sheet_name: targetSheetName,
        headers: displayHeaders.map((header: Header) => header.name),
        records: records.map((record) => ({
          ...Object.fromEntries(
            displayHeaders.map((header: Header) => [header.name, record[header.name] ?? ""])
          ),
          __details: record.__details || { cd: [], partners: [] }
        })),
        partner_description_header_found: Boolean(partnerDescriptionHeader),
        record_count: records.length,
        computed_fields: compiledRules.map((rule) => rule.targetHeader),
        rules_source: "regras/forms.json",
        rules_version: ruleConfig.schema_version ?? 1,
        source_rows_scanned: [...sourceRows.values()].reduce((max, values) => Math.max(max, values.length), 0),
        calculation_mode: "server-side-in-memory",
        writes_to_google_sheet: false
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

    return reply({ message: "Ação inválida. Use inspect, read, materials, append ou update." }, 400);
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
