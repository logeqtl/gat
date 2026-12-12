import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.0/+esm";

const SUPABASE_URL = "https://cbeoocbavfbkcgeseitk.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_fWkBteGejlLqLSw7QfJkBA_no0Fg--c";
const LOGIN_FUNCTION_URL = SUPABASE_URL + "/functions/v1/auth-login";
const NOTIFY_FUNCTION_URL = SUPABASE_URL + "/functions/v1/notify-user-approval";
const ADMIN_USERS_FUNCTION_URL = SUPABASE_URL + "/functions/v1/admin-users";

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});

const $ = (selector) => document.querySelector(selector);
const authScreen = $("#authScreen");
const appRoot = $("#appRoot");
const loginPanel = $("#loginPanel");
const registerPanel = $("#registerPanel");
const recoveryPanel = $("#recoveryPanel");
const authMessage = $("#authMessage");
const registerMessage = $("#registerMessage");
const recoveryMessage = $("#recoveryMessage");
const recoveryForm = $("#recoveryForm");
const recoverySaveButton = $("#saveRecoveryPasswordButton");
const userMenuToggle = $("#userMenuToggle");
const userMenu = $("#userMenu");
const topbarUser = $("#topbarUser");
let passwordRecoveryMode = false;
const loginButton = $("#loginButton");
const registerButton = $("#registerButton");
const adminAccessButton = $("#adminAccessButton");
const adminModal = $("#adminModal");
const adminList = $("#adminList");
const adminMessage = $("#adminMessage");
const adminTabRequests = $("#adminTabRequests");
const adminTabUsers = $("#adminTabUsers");
const adminPendingCount = $("#adminPendingCount");
const adminSearchInput = $("#adminSearchInput");
let adminUsersCache = [];
let adminCurrentTab = "requests";

function setMessage(target, message, type) {
  target.textContent = message;
  target.className = "auth-message " + (type || "info");
  target.hidden = !message;
}

function showLogin(message, type) {
  passwordRecoveryMode = false;
  loginPanel.hidden = false;
  registerPanel.hidden = true;
  recoveryPanel.hidden = true;
  setMessage(authMessage, message || "", type || "info");
  setMessage(registerMessage, "", "info");
  setMessage(recoveryMessage, "", "info");
}

function showRegister() {
  passwordRecoveryMode = false;
  loginPanel.hidden = true;
  registerPanel.hidden = false;
  recoveryPanel.hidden = true;
  setMessage(authMessage, "", "info");
  setMessage(registerMessage, "", "info");
  setMessage(recoveryMessage, "", "info");
}

function showRecovery(message, type) {
  loginPanel.hidden = true;
  registerPanel.hidden = true;
  recoveryPanel.hidden = false;
  setMessage(authMessage, "", "info");
  setMessage(registerMessage, "", "info");
  setMessage(recoveryMessage, message || "", type || "info");
}

function setBusy(button, busy, busyText, normalText) {
  button.disabled = busy;
  if (button.id === "loginButton") {
    button.setAttribute("aria-busy", busy ? "true" : "false");
    return;
  }
  button.textContent = busy ? busyText : normalText;
}

function formatPhone(value) {
  const digits = value.replace(/\D/g, "").slice(0, 11);
  if (digits.length <= 2) return digits;
  return digits.slice(0, 2) + " " + digits.slice(2);
}

$("#registerPhone").addEventListener("input", (event) => {
  const input = event.target;
  const start = input.selectionStart;
  const oldLength = input.value.length;
  input.value = formatPhone(input.value);
  const newLength = input.value.length;
  const next = Math.max(0, (start ?? newLength) + newLength - oldLength);
  input.setSelectionRange(next, next);
});

function renderPasswordToggleIcon(button, passwordVisible) {
  const icon = passwordVisible
    ? '<svg class="ill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>'
    : '<svg class="ill-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3 21 21"/><path d="M10.6 5.3A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a16.4 16.4 0 0 1-3.1 4.1"/><path d="M6.2 6.2C3.5 8 2 12 2 12s3.5 7 10 7c1.4 0 2.7-.3 3.8-.8"/></svg>';

  button.innerHTML = icon;
  button.setAttribute("aria-label", passwordVisible ? "Ocultar senha" : "Mostrar senha");
  button.title = passwordVisible ? "Ocultar senha" : "Mostrar senha";
}

document.querySelectorAll("[data-toggle-password]").forEach((button) => {
  const input = document.getElementById(button.dataset.togglePassword);
  if (!input) return;

  renderPasswordToggleIcon(button, input.type === "text");
  button.addEventListener("click", () => {
    const passwordVisible = input.type !== "text";
    input.type = passwordVisible ? "text" : "password";
    renderPasswordToggleIcon(button, passwordVisible);
  });
});

$("#showRegisterButton").addEventListener("click", showRegister);
$("#backToLoginButton").addEventListener("click", () => showLogin("", "info"));

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function showApplication(profile) {
  document.body.classList.add("authenticated");
  authScreen.hidden = true;
  appRoot.hidden = false;

  const avatar = $(".avatar");
  if (avatar) {
    const displayName = String(profile.username || profile.email || "U").trim();
    avatar.textContent = displayName.charAt(0).toUpperCase() || "U";
    avatar.title = profile.username || profile.email || "Usuário";
  }

  const isApprovedAdmin = profile.role === "admin" && profile.approval_status === "approved";
  adminAccessButton.hidden = !isApprovedAdmin;
  userMenu.hidden = true;
  userMenuToggle.setAttribute("aria-expanded", "false");
}

async function getOwnProfile(userId) {
  const { data, error } = await supabase
    .from("profiles")
    .select("id, username, email, phone, role, approval_status, is_blocked")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function checkSession() {
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error) {
    showLogin("Não foi possível verificar sua sessão. Entre novamente.", "error");
    return;
  }
  if (passwordRecoveryMode) {
    if (!session || !session.user) {
      showRecovery("O link de recuperação não é mais válido. Solicite um novo link pela tela de acesso.", "error");
      return;
    }
    showRecovery("Defina sua nova senha abaixo.", "info");
    return;
  }

  if (!session || !session.user) {
    showLogin("", "info");
    return;
  }

  try {
    const profile = await getOwnProfile(session.user.id);
    // O evento PASSWORD_RECOVERY pode chegar enquanto o perfil está sendo consultado.
    // Nesse caso, a tela de redefinição deve prevalecer sobre a abertura normal do app.
    if (passwordRecoveryMode) {
      showRecovery("Defina sua nova senha abaixo.", "info");
      return;
    }
    if (profile?.is_blocked) {
      await supabase.auth.signOut();
      showLogin("Seu acesso está bloqueado pelo administrador do GAT.", "error");
      return;
    }
    if (!profile || profile.approval_status !== "approved") {
      await supabase.auth.signOut();
      if (profile && profile.approval_status === "rejected") {
        showLogin("Seu cadastro não foi aprovado. Entre em contato com o administrador.", "error");
      } else {
        showLogin("E-mail confirmado. Seu cadastro ainda aguarda aprovação do administrador.", "warning");
      }
      return;
    }
    showApplication(profile);
  } catch (error) {
    if (passwordRecoveryMode) {
      showRecovery("Defina sua nova senha abaixo.", "info");
      return;
    }
    console.error("Falha ao validar o perfil:", error);
    await supabase.auth.signOut();
    showLogin("Não foi possível validar suas permissões. Tente novamente.", "error");
  }
}

async function loginWithIdentifier(identifier, password) {
  const response = await fetch(LOGIN_FUNCTION_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": SUPABASE_PUBLISHABLE_KEY
    },
    body: JSON.stringify({ login: identifier, password: password })
  });

  let payload = {};
  try { payload = await response.json(); } catch { /* resposta sem JSON */ }

  if (!response.ok) {
    const error = new Error(payload.message || "Não foi possível entrar.");
    error.code = payload.code;
    throw error;
  }
  if (!payload.session || !payload.profile) throw new Error("Resposta de autenticação incompleta.");

  const { error } = await supabase.auth.setSession({
    access_token: payload.session.access_token,
    refresh_token: payload.session.refresh_token
  });
  if (error) throw error;
  showApplication(payload.profile);
}

$("#loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const identifier = $("#loginIdentifier").value.trim();
  const password = $("#loginPassword").value;
  if (!identifier || !password) {
    setMessage(authMessage, "Informe usuário/e-mail e senha.", "error");
    return;
  }

  setBusy(loginButton, true, "VALIDANDO ACESSO...", "ENTRAR");
  setMessage(authMessage, "", "info");
  try {
    await loginWithIdentifier(identifier, password);
  } catch (error) {
    const messages = {
      PENDING_APPROVAL: "Cadastro localizado, mas ainda aguarda aprovação do administrador.",
      ACCOUNT_REJECTED: "Seu cadastro foi recusado. Entre em contato com o administrador.",
      ACCOUNT_BLOCKED: "Seu acesso está bloqueado pelo administrador do GAT.",
      EMAIL_NOT_CONFIRMED: "Confirme seu endereço de e-mail pelo link enviado antes de entrar.",
      INVALID_CREDENTIALS: "Usuário/e-mail ou senha inválidos."
    };
    setMessage(authMessage, messages[error.code] || error.message, "error");
  } finally {
    setBusy(loginButton, false, "VALIDANDO ACESSO...", "ENTRAR");
  }
});

$("#registerForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = $("#registerUsername").value.trim();
  const email = $("#registerEmail").value.trim().toLowerCase();
  const password = $("#registerPassword").value;
  const phone = $("#registerPhone").value.trim();

  if (!/^[A-Za-z0-9._-]{3,30}$/.test(username) || username.includes("@")) {
    setMessage(registerMessage, "O usuário deve ter de 3 a 30 caracteres: letras, números, ponto, hífen ou sublinhado.", "error");
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setMessage(registerMessage, "Informe um endereço de e-mail válido.", "error");
    return;
  }
  if (password.length < 8) {
    setMessage(registerMessage, "A senha deve ter pelo menos 8 caracteres.", "error");
    return;
  }
  if (!/^\d{2} \d{9}$/.test(phone)) {
    setMessage(registerMessage, "Telefone inválido. Informe DDD + 9 dígitos, por exemplo: 62 987654321.", "error");
    return;
  }

  setBusy(registerButton, true, "ENVIANDO CADASTRO...", "SOLICITAR CADASTRO");
  setMessage(registerMessage, "", "info");
  try {
    const redirectTo = window.location.origin + window.location.pathname;
    const { data, error } = await supabase.auth.signUp({
      email: email,
      password: password,
      options: {
        emailRedirectTo: redirectTo,
        data: { username: username.toLowerCase(), phone: phone }
      }
    });
    if (error) throw error;
    if (data.session) await supabase.auth.signOut();

    $("#registerForm").reset();
    setMessage(
      registerMessage,
      "Cadastro recebido. Confirme seu e-mail pelo link enviado. Depois, um administrador aprovará seu acesso. Você poderá entrar após as duas etapas.",
      "success"
    );
  } catch (error) {
    console.error("Erro no cadastro:", error);
    const message = /duplicate key|profiles_username_lower_uidx|already registered/i.test(error.message)
      ? "Este usuário ou e-mail já está cadastrado."
      : (error.message || "Não foi possível enviar seu cadastro.");
    setMessage(registerMessage, message, "error");
  } finally {
    setBusy(registerButton, false, "ENVIANDO CADASTRO...", "SOLICITAR CADASTRO");
  }
});

$("#forgotPasswordButton").addEventListener("click", async () => {
  const email = $("#loginIdentifier").value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    setMessage(authMessage, "Informe seu e-mail cadastrado no campo USUÁRIO / E-MAIL para receber o link de recuperação.", "warning");
    return;
  }

  const button = $("#forgotPasswordButton");
  button.disabled = true;
  setMessage(authMessage, "Enviando o link de recuperação...", "info");
  try {
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: window.location.origin + window.location.pathname
    });
    if (error) throw error;
    setMessage(authMessage, "Se este e-mail estiver cadastrado, você receberá um link para criar uma nova senha. Verifique também a caixa de spam.", "success");
  } catch (error) {
    setMessage(authMessage, error.message || "Não foi possível enviar o link de recuperação.", "error");
  } finally {
    button.disabled = false;
  }
});

recoveryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const password = $("#recoveryPassword").value;
  const confirmation = $("#recoveryPasswordConfirm").value;

  if (password.length < 8) {
    setMessage(recoveryMessage, "A nova senha deve ter pelo menos 8 caracteres.", "error");
    return;
  }
  if (password !== confirmation) {
    setMessage(recoveryMessage, "As senhas não coincidem. Confira os dois campos.", "error");
    return;
  }

  setBusy(recoverySaveButton, true, "SALVANDO...", "SALVAR NOVA SENHA");
  setMessage(recoveryMessage, "Atualizando sua senha...", "info");
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) throw new Error("Sua sessão de recuperação expirou. Solicite um novo link.");

    const { error } = await supabase.auth.updateUser({ password });
    if (error) throw error;

    recoveryForm.reset();
    await supabase.auth.signOut();
    document.body.classList.remove("authenticated");
    appRoot.hidden = true;
    authScreen.hidden = false;
    showLogin("Senha atualizada com sucesso. Entre usando sua nova senha.", "success");
  } catch (error) {
    setMessage(recoveryMessage, error.message || "Não foi possível atualizar sua senha.", "error");
  } finally {
    setBusy(recoverySaveButton, false, "SALVANDO...", "SALVAR NOVA SENHA");
  }
});

$("#backFromRecoveryButton").addEventListener("click", async () => {
  await supabase.auth.signOut();
  showLogin("", "info");
});

$("#logoutButton").addEventListener("click", async () => {
  await supabase.auth.signOut();
  document.body.classList.remove("authenticated");
  appRoot.hidden = true;
  authScreen.hidden = false;
  showLogin("Sessão encerrada.", "success");
});

userMenuToggle.addEventListener("click", (event) => {
  event.stopPropagation();
  if (adminAccessButton.hidden) return;
  userMenu.hidden = !userMenu.hidden;
  userMenuToggle.setAttribute("aria-expanded", userMenu.hidden ? "false" : "true");
});

document.addEventListener("click", (event) => {
  if (topbarUser && !topbarUser.contains(event.target)) {
    userMenu.hidden = true;
    userMenuToggle.setAttribute("aria-expanded", "false");
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    userMenu.hidden = true;
    userMenuToggle.setAttribute("aria-expanded", "false");
  }
});

adminAccessButton.addEventListener("click", async () => {
  userMenu.hidden = true;
  userMenuToggle.setAttribute("aria-expanded", "false");
  adminModal.hidden = false;
  adminMessage.hidden = true;
  await loadPendingUsers();
});

$("#closeAdminModal").addEventListener("click", () => { adminModal.hidden = true; });

adminModal.addEventListener("click", (event) => {
  if (event.target === adminModal) adminModal.hidden = true;
});

let materialsLoadSequence = 0;


const MATERIALS_FILTER_STORAGE_KEY = "gat.materials.filters.v1";
const MATERIALS_CACHE_TTL = 120000;
let materialsDataCache = null;
let materialsCacheAt = 0;
let materialsCurrentHeaders = [];
let materialsCurrentRecords = [];
let materialsFilterState = readMaterialsFilterState();

function readMaterialsFilterState() {
  try {
    const saved = JSON.parse(localStorage.getItem(MATERIALS_FILTER_STORAGE_KEY) || "{}");
    return {
      global: String(saved.global || ""),
      columns: saved.columns && typeof saved.columns === "object" ? saved.columns : {}
    };
  } catch {
    return { global: "", columns: {} };
  }
}

function saveMaterialsFilterState() {
  try {
    localStorage.setItem(MATERIALS_FILTER_STORAGE_KEY, JSON.stringify(materialsFilterState));
  } catch {
    // A tabela continua funcional mesmo se o navegador bloquear o armazenamento local.
  }
}

function normalizeMaterialsSearch(value) {
  return String(value ?? "").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("pt-BR");
}

function formatMaterialsCell(header, value) {
  if (value === null || value === undefined) return "";
  // MATERIAL is an identifier, not a quantity: never add locale thousands separators.
  if (normalizeMaterialsSearch(header) === "material") return String(value);
  return typeof value === "number"
    ? value.toLocaleString("pt-BR", { maximumFractionDigits: 3 })
    : String(value);
}

function applyMaterialsFilters() {
  const table = document.getElementById("materialsTable");
  const count = document.getElementById("materialsCount");
  const searchInput = document.getElementById("materialsGlobalSearchInput");
  const clearButton = document.getElementById("materialsGlobalSearchClear");
  if (!table || !count) return;

  const globalQuery = normalizeMaterialsSearch(searchInput?.value || materialsFilterState.global);
  const columnQueries = {};
  materialsCurrentHeaders.forEach((header) => {
    const key = normalizeMaterialsSearch(header);
    columnQueries[key] = normalizeMaterialsSearch(materialsFilterState.columns[key] || "");
  });

  const filtered = materialsCurrentRecords.filter((record) => {
    if (globalQuery) {
      const searchable = materialsCurrentHeaders
        .map((header) => normalizeMaterialsSearch(record[header]))
        .join(" ");
      if (!searchable.includes(globalQuery)) return false;
    }
    return materialsCurrentHeaders.every((header) => {
      const query = columnQueries[normalizeMaterialsSearch(header)];
      return !query || normalizeMaterialsSearch(record[header]).includes(query);
    });
  });

  const tbody = table.tBodies[0];
  if (!tbody) return;
  tbody.replaceChildren();

  const fragment = document.createDocumentFragment();
  if (!filtered.length) {
    const row = document.createElement("tr");
    row.className = "materials-filter-empty";
    const cell = document.createElement("td");
    cell.colSpan = Math.max(materialsCurrentHeaders.length, 1);
    cell.textContent = materialsCurrentRecords.length
      ? "Nenhum registro corresponde aos filtros aplicados."
      : "Nenhum registro encontrado.";
    row.appendChild(cell);
    fragment.appendChild(row);
  } else {
    filtered.forEach((record) => {
      const row = document.createElement("tr");
      materialsCurrentHeaders.forEach((header) => {
        const cell = document.createElement("td");
        cell.textContent = formatMaterialsCell(header, record[header]);
        if (cell.textContent) cell.title = cell.textContent;

        const normalizedHeader = normalizeMaterialsSearch(header);
        const cellValue = Number(record[header]);
        if (cellValue > 0 && normalizedHeader === "cd" && record.__details?.cd?.length) {
          cell.classList.add("has-materials-tooltip");
          cell.dataset.tooltipType = "cd";
          cell._materialsTooltipDetails = record.__details.cd;
        } else if (cellValue > 0 && normalizedHeader === "parceiras" && record.__details?.partners?.length) {
          cell.classList.add("has-materials-tooltip");
          cell.dataset.tooltipType = "partners";
          cell._materialsTooltipDetails = record.__details.partners;
        }
        row.appendChild(cell);
      });
      fragment.appendChild(row);
    });
  }
  tbody.appendChild(fragment);

  const hasFilters = Boolean(globalQuery) ||
    Object.values(columnQueries).some((value) => Boolean(value));
  count.textContent = hasFilters
    ? filtered.length.toLocaleString("pt-BR") + " DE " + materialsCurrentRecords.length.toLocaleString("pt-BR") + " REGISTROS"
    : materialsCurrentRecords.length.toLocaleString("pt-BR") + " REGISTROS";

  if (clearButton) clearButton.hidden = !globalQuery;

  table.querySelectorAll(".materials-column-filter-wrap").forEach((wrapper) => {
    const input = wrapper.querySelector(".materials-column-filter");
    const clear = wrapper.querySelector(".materials-column-filter-clear");
    if (clear) clear.hidden = !input?.value;
  });
}

function lockMaterialsColumnWidths(table) {
  if (!table || table.dataset.columnWidthsLocked === "true") return;

  const headingRow = table.tHead?.rows?.[0];
  if (!headingRow || !headingRow.cells.length) return;

  // Captura as larguras antes de exibir os filtros, quando eles ainda não
  // participam do cálculo automático de largura da tabela.
  const widths = Array.from(headingRow.cells).map((cell) =>
    Math.ceil(cell.getBoundingClientRect().width)
  );
  if (widths.some((width) => !Number.isFinite(width) || width <= 0)) return;

  let colgroup = table.querySelector(":scope > colgroup");
  if (!colgroup) {
    colgroup = document.createElement("colgroup");
    table.insertBefore(colgroup, table.firstChild);
  } else {
    colgroup.replaceChildren();
  }

  widths.forEach((width) => {
    const col = document.createElement("col");
    col.style.width = width + "px";
    colgroup.appendChild(col);
  });

  // A largura total e cada coluna ficam congeladas neste primeiro cálculo.
  // Assim, a linha de filtros não consegue redistribuir nem alargar as colunas.
  table.style.tableLayout = "fixed";
  table.style.width = widths.reduce((total, width) => total + width, 0) + "px";
  table.dataset.columnWidthsLocked = "true";
}

function renderMaterialsTable(headers, records) {
  const scroll = document.getElementById("materialsTableScroll");
  const table = document.getElementById("materialsTable");
  const status = document.getElementById("materialsStatus");
  const searchInput = document.getElementById("materialsGlobalSearchInput");
  const clearButton = document.getElementById("materialsGlobalSearchClear");
  if (!scroll || !table) return;

  materialsCurrentHeaders = headers.slice();
  materialsCurrentRecords = records.slice();
  materialsFilterState = readMaterialsFilterState();

  if (searchInput) searchInput.value = materialsFilterState.global;
  if (clearButton) clearButton.hidden = !materialsFilterState.global;

  table.replaceChildren();
  table.style.removeProperty("table-layout");
  table.style.removeProperty("width");
  table.style.removeProperty("min-width");
  delete table.dataset.columnWidthsLocked;

  const thead = document.createElement("thead");
  const headingRow = document.createElement("tr");
  materialsCurrentHeaders.forEach((name) => {
    const th = document.createElement("th");
    th.textContent = name;
    th.title = name;
    headingRow.appendChild(th);
  });
  thead.appendChild(headingRow);

  const filterRow = document.createElement("tr");
  filterRow.className = "filter-row";
  filterRow.id = "materialsColumnFilterRow";
  filterRow.hidden = true;
  materialsCurrentHeaders.forEach((name) => {
    const th = document.createElement("th");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "materials-column-filter";
    input.autocomplete = "off";
    input.placeholder = "Filtrar";
    input.setAttribute("aria-label", "Filtrar coluna " + name);
    input.dataset.headerKey = normalizeMaterialsSearch(name);
    input.value = materialsFilterState.columns[input.dataset.headerKey] || "";

    const filterWrap = document.createElement("div");
    filterWrap.className = "materials-column-filter-wrap";
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "materials-column-filter-clear";
    clearButton.textContent = "×";
    clearButton.title = "Limpar filtro";
    clearButton.setAttribute("aria-label", "Limpar filtro da coluna " + name);
    clearButton.hidden = !input.value;

    filterWrap.append(input, clearButton);
    th.appendChild(filterWrap);
    filterRow.appendChild(th);
  });
  thead.appendChild(filterRow);
  table.appendChild(thead);
  table.appendChild(document.createElement("tbody"));

  scroll.hidden = false;
  if (status) status.hidden = true;
  applyMaterialsFilters();
}

async function loadMaterialsTable(forceRefresh = false) {
  const sequence = ++materialsLoadSequence;
  const status = document.getElementById("materialsStatus");
  const count = document.getElementById("materialsCount");
  const scroll = document.getElementById("materialsTableScroll");
  const refresh = document.getElementById("materialsRefresh");
  if (!status || !count || !scroll) return;

  if (!forceRefresh && materialsDataCache && Date.now() - materialsCacheAt < MATERIALS_CACHE_TTL) {
    status.hidden = true;
    renderMaterialsTable(materialsDataCache.headers, materialsDataCache.records);
    if (refresh) refresh.disabled = false;
    return;
  }

  status.hidden = true;
  status.className = "materials-status";
  status.textContent = "";
  count.textContent = "CARREGANDO...";
  scroll.hidden = true;
  const table = document.getElementById("materialsTable");
  if (table) table.replaceChildren();
  if (refresh) refresh.disabled = true;

  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session || !session.access_token) throw new Error("Sua sessão expirou. Entre novamente.");

    const response = await fetch(SUPABASE_URL + "/functions/v1/sheets-api", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY,
        "Authorization": "Bearer " + session.access_token
      },
      body: JSON.stringify({ action: "materials" })
    });

    let result = {};
    try { result = await response.json(); } catch { /* resposta sem JSON */ }
    if (!response.ok) throw new Error(result.message || "Não foi possível carregar os dados e calcular as regras.");
    if (sequence !== materialsLoadSequence) return;

    const headers = Array.isArray(result.headers) ? result.headers : [];
    const records = Array.isArray(result.records) ? result.records : [];
    materialsDataCache = { headers, records };
    materialsCacheAt = Date.now();
    renderMaterialsTable(headers, records);
  } catch (error) {
    if (sequence !== materialsLoadSequence) return;
    status.className = "materials-status error";
    status.textContent = error.message || "Falha ao calcular os dados da aba GAT.";
    status.hidden = false;
    count.textContent = "ERRO NA CONSULTA";
  } finally {
    if (sequence === materialsLoadSequence && refresh) refresh.disabled = false;
  }
}

document.addEventListener("gat:load-materials", () => loadMaterialsTable(false));

document.addEventListener("input", (event) => {
  const target = event.target;
  if (target.id === "materialsGlobalSearchInput") {
    materialsFilterState.global = target.value;
    saveMaterialsFilterState();
    applyMaterialsFilters();
    return;
  }
  if (target.classList?.contains("materials-column-filter")) {
    const key = target.dataset.headerKey;
    materialsFilterState.columns[key] = target.value;
    saveMaterialsFilterState();
    applyMaterialsFilters();
  }
});

function formatMaterialsTooltipQuantity(value) {
  const number = Number(value);
  return Number.isFinite(number)
    ? number.toLocaleString("pt-BR", { maximumFractionDigits: 3 })
    : String(value ?? "0");
}

function getMaterialsHoverTooltip() {
  let tooltip = document.getElementById("materialsHoverTooltip");
  if (!tooltip) {
    tooltip = document.createElement("div");
    tooltip.id = "materialsHoverTooltip";
    tooltip.className = "materials-hover-tooltip";
    tooltip.hidden = true;
    tooltip.setAttribute("role", "dialog");
    tooltip.setAttribute("aria-modal", "false");
    document.body.appendChild(tooltip);
  }
  return tooltip;
}

function addMaterialsTooltipLine(container, text, quantity) {
  const line = document.createElement("div");
  line.className = "materials-hover-line";
  const label = document.createElement("span");
  label.textContent = text;
  const value = document.createElement("strong");
  value.textContent = formatMaterialsTooltipQuantity(quantity);
  line.append(label, value);
  container.appendChild(line);
}

function showMaterialsHoverTooltip(cell) {
  const type = cell.dataset.tooltipType;
  const details = cell._materialsTooltipDetails;
  if (!type || !Array.isArray(details) || !details.length) return;

  const tooltip = getMaterialsHoverTooltip();
  tooltip.replaceChildren();

  const header = document.createElement("div");
  header.className = "materials-hover-header";

  const heading = document.createElement("div");
  heading.className = "materials-hover-title";
  heading.textContent = type === "cd" ? "SALDO CD" : "SALDO PARCEIRAS";

  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "materials-hover-close";
  closeButton.id = "materialsHoverTooltipClose";
  closeButton.setAttribute("aria-label", "Fechar janela");
  closeButton.title = "Fechar";
  closeButton.textContent = "×";

  header.append(heading, closeButton);
  tooltip.appendChild(header);

  if (type === "cd") {
    details.forEach((item) => {
      addMaterialsTooltipLine(tooltip, item.deposit || "DEPÓSITO NÃO INFORMADO", item.quantity);
    });
  } else {
    details.forEach((partner) => {
      const group = document.createElement("section");
      group.className = "materials-hover-partner";

      const partnerName = String(partner.name || "").trim();
      if (partnerName) {
        const name = document.createElement("div");
        name.className = "materials-hover-partner-name";
        name.textContent = partnerName;
        group.appendChild(name);
      }

      (partner.locations || []).forEach((location) => {
        addMaterialsTooltipLine(
          group,
          (location.center || "CENTRO NÃO INFORMADO") + " - " +
            (location.deposit || "DEPÓSITO NÃO INFORMADO"),
          location.quantity
        );
      });
      tooltip.appendChild(group);
    });
  }

  tooltip.hidden = false;
  const cellRect = cell.getBoundingClientRect();
  const tooltipRect = tooltip.getBoundingClientRect();
  const margin = 10;
  let left = cellRect.left;
  if (left + tooltipRect.width > window.innerWidth - margin) {
    left = window.innerWidth - tooltipRect.width - margin;
  }
  left = Math.max(margin, left);

  let top = cellRect.bottom + 7;
  if (top + tooltipRect.height > window.innerHeight - margin && cellRect.top > tooltipRect.height + margin) {
    top = cellRect.top - tooltipRect.height - 7;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - tooltipRect.height - margin));
  tooltip.style.left = left + "px";
  tooltip.style.top = top + "px";
}

function hideMaterialsHoverTooltip() {
  const tooltip = document.getElementById("materialsHoverTooltip");
  if (tooltip) tooltip.hidden = true;
}

document.addEventListener("click", (event) => {
  const target = event.target;

  if (target.closest?.("#materialsHoverTooltipClose")) {
    hideMaterialsHoverTooltip();
    return;
  }

  const balanceCell = target.closest?.("td[data-tooltip-type]");
  if (balanceCell) {
    showMaterialsHoverTooltip(balanceCell);
    return;
  }

  if (target.closest?.("#materialsFilterToggle")) {
    const row = document.getElementById("materialsColumnFilterRow");
    const button = document.getElementById("materialsFilterToggle");
    if (row && button) {
      if (row.hidden) {
        const table = document.getElementById("materialsTable");
        lockMaterialsColumnWidths(table);
      }
      row.hidden = !row.hidden;
      button.setAttribute("aria-expanded", row.hidden ? "false" : "true");
      button.title = row.hidden ? "Exibir filtros" : "Ocultar filtros";
      button.setAttribute("aria-label", row.hidden ? "Exibir filtros" : "Ocultar filtros");
    }
    return;
  }
  const columnClearButton = target.closest?.(".materials-column-filter-clear");
  if (columnClearButton) {
    const wrapper = columnClearButton.closest(".materials-column-filter-wrap");
    const input = wrapper?.querySelector(".materials-column-filter");
    if (input) {
      input.value = "";
      materialsFilterState.columns[input.dataset.headerKey] = "";
      saveMaterialsFilterState();
      applyMaterialsFilters();
      input.focus();
    }
    return;
  }
  if (target.closest?.("#materialsGlobalSearchClear")) {
    const input = document.getElementById("materialsGlobalSearchInput");
    if (input) {
      input.value = "";
      materialsFilterState.global = "";
      saveMaterialsFilterState();
      applyMaterialsFilters();
      input.focus();
    }
    return;
  }
  if (target.closest?.("#materialsRefresh")) loadMaterialsTable(true);
});


/* ============================================================
   ESTOQUE GERAL · IMPORTAÇÃO LOCAL DO TEMP_GAT.JSON
   O Python continua executando a MB52 no Edge dedicado.
   O navegador GAT lê o JSON gerado na pasta Downloads.
   ============================================================ */

const STOCK_DB_NAME = "gat-stock-local-import-v1";
const STOCK_FILTER_STORAGE_KEY = "gat.stock.filters.v1";
let stockDirectoryHandle = null;
let stockFolderReady = false;
let stockCurrentHeaders = [];
let stockCurrentRecords = [];
let stockDataCache = null;
let stockFilterState = readStockFilterState();

function readStockFilterState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STOCK_FILTER_STORAGE_KEY) || "{}");
    return {
      global: String(saved.global || ""),
      columns: saved.columns && typeof saved.columns === "object" ? saved.columns : {}
    };
  } catch {
    return { global: "", columns: {} };
  }
}

function saveStockFilterState() {
  try {
    localStorage.setItem(STOCK_FILTER_STORAGE_KEY, JSON.stringify(stockFilterState));
  } catch {
    // A tabela continua funcional sem a persistência dos filtros.
  }
}

function openStockHandleDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(STOCK_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("handles")) db.createObjectStore("handles");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Não foi possível abrir o armazenamento local."));
  });
}

async function getStockDirectoryHandle() {
  const db = await openStockHandleDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction("handles", "readonly").objectStore("handles").get("downloads");
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error("Não foi possível recuperar a pasta Downloads."));
    });
  } finally {
    db.close();
  }
}

async function saveStockDirectoryHandle(handle) {
  const db = await openStockHandleDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction("handles", "readwrite").objectStore("handles").put(handle, "downloads");
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error("Não foi possível salvar a pasta Downloads."));
    });
  } finally {
    db.close();
  }
}

function setStockStatus(message, type = "") {
  const status = document.getElementById("stockStatus");
  if (!status) return;
  status.className = "materials-status" + (type ? " " + type : "");
  status.textContent = message;
  status.hidden = false;
}

function setStockFolderUi(ready, message = "") {
  stockFolderReady = ready;
  const setup = document.getElementById("stockSetup");
  const setupText = document.getElementById("stockSetupText");
  const consult = document.getElementById("stockConsult");
  if (setup) setup.hidden = ready;
  if (setupText && message) setupText.textContent = message;
  if (consult) consult.disabled = !ready;
}

async function linkStockDownloads() {
  const button = document.getElementById("stockLinkDownloads");
  if (button) button.disabled = true;

  try {
    if (!window.showDirectoryPicker) {
      throw new Error("Este navegador não oferece acesso persistente à pasta. Use Chrome ou Edge atualizados.");
    }

    if (!stockDirectoryHandle) {
      stockDirectoryHandle = await window.showDirectoryPicker({
        id: "gat-mb52-downloads",
        mode: "read",
        startIn: "downloads"
      });
      await saveStockDirectoryHandle(stockDirectoryHandle);
    }

    let permission = await stockDirectoryHandle.queryPermission({ mode: "read" });
    if (permission !== "granted") {
      permission = await stockDirectoryHandle.requestPermission({ mode: "read" });
    }
    if (permission !== "granted") {
      throw new Error("O navegador não autorizou a leitura da pasta selecionada.");
    }

    setStockFolderUi(true);
    setStockStatus("PASTA VINCULADA. O GAT PODERÁ IMPORTAR O TEMP AUTOMATICAMENTE.");
    await loadStockJsonFromDownloads(true);
  } catch (error) {
    setStockFolderUi(false, "SELECIONE A PASTA DOWNLOADS E AUTORIZE A LEITURA UMA ÚNICA VEZ.");
    setStockStatus(error.message || "Não foi possível vincular a pasta Downloads.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

async function initializeStockLocalImport() {
  const consult = document.getElementById("stockConsult");
  if (consult) consult.disabled = true;

  try {
    if (!window.showDirectoryPicker || !window.indexedDB) {
      setStockFolderUi(false, "A IMPORTAÇÃO AUTOMÁTICA EXIGE CHROME OU EDGE ATUALIZADO.");
      setStockStatus("RECURSO DE ACESSO À PASTA NÃO DISPONÍVEL NESTE NAVEGADOR.", "error");
      return;
    }

    stockDirectoryHandle = await getStockDirectoryHandle();
    if (!stockDirectoryHandle) {
      setStockFolderUi(false, "VINCULE UMA VEZ A PASTA DOWNLOADS PARA IMPORTAR O TEMP AUTOMATICAMENTE.");
      setStockStatus("CONFIGURAÇÃO INICIAL NECESSÁRIA: VINCULE A PASTA DOWNLOADS.");
      return;
    }

    const permission = await stockDirectoryHandle.queryPermission({ mode: "read" });
    if (permission !== "granted") {
      setStockFolderUi(false, "AUTORIZE NOVAMENTE O ACESSO À PASTA DOWNLOADS.");
      setStockStatus("O NAVEGADOR PRECISA DE AUTORIZAÇÃO PARA LER O TEMP.", "error");
      return;
    }

    setStockFolderUi(true);
    await loadStockJsonFromDownloads(true);
  } catch (error) {
    setStockFolderUi(false, "VINCULE A PASTA DOWNLOADS PARA HABILITAR A IMPORTAÇÃO.");
    setStockStatus(error.message || "Não foi possível acessar a pasta Downloads.", "error");
  }
}

async function readStockJsonFile() {
  if (!stockDirectoryHandle) throw new Error("A pasta Downloads ainda não foi vinculada.");
  const permission = await stockDirectoryHandle.queryPermission({ mode: "read" });
  if (permission !== "granted") throw new Error("A autorização da pasta Downloads expirou. Vincule a pasta novamente.");

  const fileHandle = await stockDirectoryHandle.getFileHandle("TEMP_GAT.json");
  const file = await fileHandle.getFile();
  return JSON.parse(await file.text());
}

function formatStockCell(header, value) {
  if (value === null || value === undefined) return "";
  if (normalizeMaterialsSearch(header) === "material") return String(value);
  return typeof value === "number"
    ? value.toLocaleString("pt-BR", { maximumFractionDigits: 3 })
    : String(value);
}

function applyStockFilters() {
  const table = document.getElementById("stockTable");
  const count = document.getElementById("stockCount");
  const searchInput = document.getElementById("stockGlobalSearchInput");
  const clearButton = document.getElementById("stockGlobalSearchClear");
  if (!table || !count) return;

  const globalQuery = normalizeMaterialsSearch(searchInput?.value || stockFilterState.global);
  const columnQueries = {};
  stockCurrentHeaders.forEach(header => {
    const key = normalizeMaterialsSearch(header);
    columnQueries[key] = normalizeMaterialsSearch(stockFilterState.columns[key] || "");
  });

  const filtered = stockCurrentRecords.filter(record => {
    if (globalQuery) {
      const searchable = stockCurrentHeaders.map(header => normalizeMaterialsSearch(record[header])).join(" ");
      if (!searchable.includes(globalQuery)) return false;
    }
    return stockCurrentHeaders.every(header => {
      const query = columnQueries[normalizeMaterialsSearch(header)];
      return !query || normalizeMaterialsSearch(record[header]).includes(query);
    });
  });

  const tbody = table.tBodies[0];
  if (!tbody) return;
  tbody.replaceChildren();

  const fragment = document.createDocumentFragment();
  if (!filtered.length) {
    const row = document.createElement("tr");
    row.className = "materials-filter-empty";
    const cell = document.createElement("td");
    cell.colSpan = Math.max(stockCurrentHeaders.length, 1);
    cell.textContent = stockCurrentRecords.length
      ? "Nenhum registro corresponde aos filtros aplicados."
      : "Nenhum registro encontrado.";
    row.appendChild(cell);
    fragment.appendChild(row);
  } else {
    filtered.forEach(record => {
      const row = document.createElement("tr");
      stockCurrentHeaders.forEach(header => {
        const cell = document.createElement("td");
        cell.textContent = formatStockCell(header, record[header]);
        if (cell.textContent) cell.title = cell.textContent;
        row.appendChild(cell);
      });
      fragment.appendChild(row);
    });
  }
  tbody.appendChild(fragment);

  const hasFilters = Boolean(globalQuery) || Object.values(columnQueries).some(Boolean);
  count.textContent = hasFilters
    ? filtered.length.toLocaleString("pt-BR") + " DE " + stockCurrentRecords.length.toLocaleString("pt-BR") + " REGISTROS"
    : stockCurrentRecords.length.toLocaleString("pt-BR") + " REGISTROS";
  if (clearButton) clearButton.hidden = !globalQuery;

  table.querySelectorAll(".materials-column-filter-wrap").forEach(wrapper => {
    const input = wrapper.querySelector(".stock-column-filter");
    const clear = wrapper.querySelector(".stock-column-filter-clear");
    if (input && clear) clear.hidden = !input.value;
  });
}

function renderStockTable(headers, records) {
  const scroll = document.getElementById("stockTableScroll");
  const table = document.getElementById("stockTable");
  const searchInput = document.getElementById("stockGlobalSearchInput");
  const clearButton = document.getElementById("stockGlobalSearchClear");
  if (!scroll || !table) return;

  stockCurrentHeaders = headers.slice();
  stockCurrentRecords = records.slice();
  stockFilterState = readStockFilterState();
  if (searchInput) searchInput.value = stockFilterState.global;
  if (clearButton) clearButton.hidden = !stockFilterState.global;

  table.replaceChildren();
  table.style.removeProperty("table-layout");
  table.style.removeProperty("width");
  table.style.removeProperty("min-width");
  delete table.dataset.columnWidthsLocked;

  const thead = document.createElement("thead");
  const headingRow = document.createElement("tr");
  stockCurrentHeaders.forEach(name => {
    const th = document.createElement("th");
    th.textContent = name;
    th.title = name;
    headingRow.appendChild(th);
  });
  thead.appendChild(headingRow);

  const filterRow = document.createElement("tr");
  filterRow.className = "filter-row";
  filterRow.id = "stockColumnFilterRow";
  filterRow.hidden = true;
  stockCurrentHeaders.forEach(name => {
    const th = document.createElement("th");
    const input = document.createElement("input");
    input.type = "text";
    input.className = "stock-column-filter";
    input.autocomplete = "off";
    input.placeholder = "Filtrar";
    input.setAttribute("aria-label", "Filtrar coluna " + name);
    input.dataset.headerKey = normalizeMaterialsSearch(name);
    input.value = stockFilterState.columns[input.dataset.headerKey] || "";

    const filterWrap = document.createElement("div");
    filterWrap.className = "materials-column-filter-wrap";
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "stock-column-filter-clear";
    clearButton.textContent = "×";
    clearButton.title = "Limpar filtro";
    clearButton.setAttribute("aria-label", "Limpar filtro da coluna " + name);
    clearButton.hidden = !input.value;
    filterWrap.append(input, clearButton);
    th.appendChild(filterWrap);
    filterRow.appendChild(th);
  });
  thead.appendChild(filterRow);
  table.appendChild(thead);
  table.appendChild(document.createElement("tbody"));

  scroll.hidden = false;
  applyStockFilters();
}

async function loadStockJsonFromDownloads(silent = false) {
  try {
    const payload = await readStockJsonFile();
    if (payload.status === "error") {
      throw new Error(payload.message || "O fluxo MB52 retornou um erro.");
    }
    if (payload.status !== "success" || !Array.isArray(payload.headers) || !Array.isArray(payload.records)) {
      throw new Error("O arquivo TEMP_GAT.json não contém dados válidos.");
    }
    stockDataCache = payload;
    renderStockTable(payload.headers, payload.records);
    const when = payload.generated_at ? new Date(payload.generated_at).toLocaleString("pt-BR") : "";
    setStockStatus(
      "IMPORTAÇÃO CONCLUÍDA: " + Number(payload.row_count ?? payload.records.length).toLocaleString("pt-BR") +
      " REGISTROS" + (when ? " · " + when : ""),
      "success"
    );
    return payload;
  } catch (error) {
    if (!silent || error.name !== "NotFoundError") {
      if (error.name === "NotFoundError") {
        setStockStatus("AINDA NÃO EXISTE TEMP_GAT.JSON NA PASTA DOWNLOADS. CLIQUE EM CONSULTAR.", "");
      } else {
        setStockStatus(error.message || "Não foi possível importar os dados da MB52.", "error");
      }
    }
    return null;
  }
}

function launchStockPython(runId) {
  const link = document.createElement("a");
  link.href = "gatmb52://run?request=" + encodeURIComponent(runId);
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function waitStock(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function runStockConsult() {
  const button = document.getElementById("stockConsult");
  if (!stockFolderReady || !stockDirectoryHandle) {
    setStockFolderUi(false, "VINCULE A PASTA DOWNLOADS ANTES DA PRIMEIRA CONSULTA.");
    setStockStatus("CONFIGURAÇÃO INICIAL NECESSÁRIA: VINCULE A PASTA DOWNLOADS.");
    return;
  }
  if (button?.disabled) return;

  const runId = (window.crypto && crypto.randomUUID)
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2);
  const iniciadoEm = Date.now();

  // A chamada do protocolo acontece antes de qualquer await, dentro do clique real.
  if (button) button.disabled = true;
  setStockStatus("EXECUTANDO MB52 NO EDGE DEDICADO. AGUARDANDO O ARQUIVO TEMP...");
  try {
    launchStockPython(runId);
  } catch (error) {
    if (button) button.disabled = false;
    setStockStatus("NÃO FOI POSSÍVEL ACIONAR O EXECUTOR LOCAL: " + (error.message || error), "error");
    return;
  }

  try {
    const limite = Date.now() + 300000;
    while (Date.now() < limite) {
      try {
        const payload = await readStockJsonFile();
        if (payload.run_id === runId && payload.status === "error") {
          throw new Error(payload.message || "O fluxo MB52 retornou um erro.");
        }
        if (payload.run_id === runId && payload.status === "success") {
          stockDataCache = payload;
          renderStockTable(payload.headers || [], payload.records || []);
          const when = payload.generated_at ? new Date(payload.generated_at).toLocaleString("pt-BR") : "";
          setStockStatus(
            "IMPORTAÇÃO CONCLUÍDA: " + Number(payload.row_count ?? payload.records?.length ?? 0).toLocaleString("pt-BR") +
            " REGISTROS" + (when ? " · " + when : ""),
            "success"
          );
          return;
        }
      } catch (error) {
        if (error.name !== "NotFoundError" && !String(error.message || "").includes("JSON")) {
          if (Date.now() - iniciadoEm > 5000) {
            throw error;
          }
        }
      }
      await waitStock(1000);
    }
    throw new Error("Tempo limite excedido. Verifique se o Edge concluiu a consulta e consulte o log mb52.log.");
  } catch (error) {
    setStockStatus(error.message || "Falha ao executar/importar a MB52.", "error");
  } finally {
    if (button) button.disabled = false;
  }
}

document.addEventListener("gat:open-stock", () => {
  initializeStockLocalImport();
});

document.addEventListener("click", event => {
  if (event.target.closest?.("#stockLinkDownloads")) {
    linkStockDownloads();
    return;
  }
  if (event.target.closest?.("#stockFilterToggle")) {
    const row = document.getElementById("stockColumnFilterRow");
    const button = document.getElementById("stockFilterToggle");
    if (row && button) {
      row.hidden = !row.hidden;
      button.setAttribute("aria-expanded", row.hidden ? "false" : "true");
      button.title = row.hidden ? "Exibir filtros" : "Ocultar filtros";
      button.setAttribute("aria-label", row.hidden ? "Exibir filtros" : "Ocultar filtros");
    }
    return;
  }
  const stockClear = event.target.closest?.(".stock-column-filter-clear");
  if (stockClear) {
    const wrapper = stockClear.closest(".materials-column-filter-wrap");
    const input = wrapper?.querySelector(".stock-column-filter");
    if (input) {
      input.value = "";
      stockFilterState.columns[input.dataset.headerKey] = "";
      saveStockFilterState();
      applyStockFilters();
      input.focus();
    }
    return;
  }
  if (event.target.closest?.("#stockGlobalSearchClear")) {
    const input = document.getElementById("stockGlobalSearchInput");
    if (input) {
      input.value = "";
      stockFilterState.global = "";
      saveStockFilterState();
      applyStockFilters();
      input.focus();
    }
    return;
  }
  if (event.target.closest?.("#stockRefresh")) {
    loadStockJsonFromDownloads(false);
    return;
  }
  if (event.target.closest?.("#stockConsult")) {
    runStockConsult();
  }
});

document.addEventListener("input", event => {
  const target = event.target;
  if (target.id === "stockGlobalSearchInput") {
    stockFilterState.global = target.value;
    saveStockFilterState();
    applyStockFilters();
    return;
  }
  if (target.classList?.contains("stock-column-filter")) {
    stockFilterState.columns[target.dataset.headerKey] = target.value;
    saveStockFilterState();
    applyStockFilters();
  }
});


async function notifyUserApproval(userId, status) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session || !session.access_token) throw new Error("Sua sessão administrativa expirou.");

  const response = await fetch(NOTIFY_FUNCTION_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": SUPABASE_PUBLISHABLE_KEY,
      "Authorization": "Bearer " + session.access_token
    },
    body: JSON.stringify({ user_id: userId, status: status })
  });
  let result = {};
  try { result = await response.json(); } catch { /* resposta sem JSON */ }
  if (!response.ok) throw new Error(result.message || "Não foi possível enviar a notificação.");
  return result;
}

async function callAdminUsers(action, payload = {}) {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error("Sua sessão administrativa expirou.");

  const response = await fetch(ADMIN_USERS_FUNCTION_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "apikey": SUPABASE_PUBLISHABLE_KEY,
      "Authorization": "Bearer " + session.access_token
    },
    body: JSON.stringify({ action, ...payload })
  });

  let result = {};
  try { result = await response.json(); } catch { /* resposta sem JSON */ }
  if (!response.ok) throw new Error(result.message || "Não foi possível executar a ação administrativa.");
  return result;
}

function setAdminTab(tab) {
  adminCurrentTab = tab === "users" ? "users" : "requests";
  adminTabRequests.classList.toggle("active", adminCurrentTab === "requests");
  adminTabUsers.classList.toggle("active", adminCurrentTab === "users");
  adminTabRequests.setAttribute("aria-selected", adminCurrentTab === "requests" ? "true" : "false");
  adminTabUsers.setAttribute("aria-selected", adminCurrentTab === "users" ? "true" : "false");
  renderAdminUsers();
}

function renderAdminUsers() {
  const search = normalizeMaterialsSearch(adminSearchInput?.value || "");
  const pending = adminUsersCache.filter((user) => user.approval_status === "pending");
  const filtered = adminUsersCache.filter((user) => {
    const isPending = user.approval_status === "pending";
    if (adminCurrentTab === "requests" && !isPending) return false;
    if (adminCurrentTab === "users" && isPending) return false;
    if (!search) return true;
    return [user.username, user.email, user.phone]
      .some((value) => normalizeMaterialsSearch(value || "").includes(search));
  });

  adminPendingCount.textContent = String(pending.length);
  if (!filtered.length) {
    adminList.innerHTML = adminCurrentTab === "requests"
      ? '<div class="admin-empty">Não há solicitações aguardando aprovação.</div>'
      : '<div class="admin-empty">Nenhum usuário encontrado.</div>';
    return;
  }

  adminList.innerHTML = filtered.map((user) => {
    const name = escapeHtml(user.username || "USUÁRIO SEM NOME");
    const email = escapeHtml(user.email || "");
    const phone = escapeHtml(user.phone || "TELEFONE NÃO INFORMADO");
    const created = user.created_at ? new Date(user.created_at).toLocaleString("pt-BR") : "";
    const isAdmin = user.role === "admin";
    let statusText = "ACESSO REVOGADO";
    let statusClass = "revoked";
    if (user.approval_status === "pending") {
      statusText = "AGUARDANDO APROVAÇÃO";
      statusClass = "pending";
    } else if (user.approval_status === "approved" && user.is_blocked) {
      statusText = "BLOQUEADO";
      statusClass = "blocked";
    } else if (user.approval_status === "approved") {
      statusText = isAdmin ? "ADMINISTRADOR" : "ATIVO";
      statusClass = isAdmin ? "admin" : "approved";
    }

    let actions = "";
    if (user.approval_status === "pending") {
      actions =
        '<button type="button" class="approve-user" data-admin-action="status" data-user-id="' + escapeHtml(user.id) + '" data-status="approved">APROVAR</button>' +
        '<button type="button" class="reject-user" data-admin-action="status" data-user-id="' + escapeHtml(user.id) + '" data-status="rejected">RECUSAR</button>';
    } else if (user.approval_status === "approved" && !isAdmin) {
      if (user.is_blocked) {
        actions =
          '<button type="button" class="unblock-user" data-admin-action="block" data-user-id="' + escapeHtml(user.id) + '" data-blocked="false">DESBLOQUEAR</button>';
      } else {
        actions =
          '<button type="button" class="block-user" data-admin-action="block" data-user-id="' + escapeHtml(user.id) + '" data-blocked="true">BLOQUEAR</button>';
      }
      actions += '<button type="button" class="reject-user" data-admin-action="status" data-user-id="' + escapeHtml(user.id) + '" data-status="rejected">REVOGAR ACESSO</button>';
    } else if (user.approval_status === "rejected" && !isAdmin) {
      actions = '<button type="button" class="approve-user" data-admin-action="status" data-user-id="' + escapeHtml(user.id) + '" data-status="approved">REAPROVAR</button>';
    }

    return '<article class="pending-user">' +
      '<div class="pending-user-main">' +
        '<div class="admin-user-title"><b>' + name + '</b><span class="admin-user-status ' + statusClass + '">' + statusText + '</span></div>' +
        '<span>' + email + '</span>' +
        '<small>' + phone + (created ? " · CADASTRO: " + escapeHtml(created) : "") + '</small>' +
      '</div>' +
      (actions ? '<div class="pending-user-actions">' + actions + '</div>' : '') +
    '</article>';
  }).join("");
}

async function loadPendingUsers() {
  adminList.innerHTML = '<div class="admin-empty">Carregando usuários...</div>';
  setMessage(adminMessage, "", "info");
  try {
    const result = await callAdminUsers("list");
    adminUsersCache = Array.isArray(result.users) ? result.users : [];
    renderAdminUsers();
  } catch (error) {
    adminList.innerHTML = '<div class="admin-empty error">' + escapeHtml(error.message || "Falha ao carregar usuários.") + '</div>';
  }
}

adminTabRequests.addEventListener("click", () => setAdminTab("requests"));
adminTabUsers.addEventListener("click", () => setAdminTab("users"));
adminSearchInput.addEventListener("input", renderAdminUsers);

adminList.addEventListener("click", async (event) => {
  const button = event.target.closest("button[data-admin-action][data-user-id]");
  if (!button) return;

  const userId = button.dataset.userId;
  const actionType = button.dataset.adminAction;
  const blocked = button.dataset.blocked === "true";
  const status = button.dataset.status;
  const user = adminUsersCache.find((item) => item.id === userId);
  const label = user?.username || user?.email || "este usuário";

  let confirmation = "";
  const isRevokingApprovedAccess = actionType === "status" &&
    status === "rejected" && user?.approval_status === "approved";
  if (actionType === "status") {
    if (isRevokingApprovedAccess) {
      confirmation = "Confirma a revogação do acesso de " + label + "? O usuário perderá a aprovação.";
    } else {
      confirmation = status === "approved"
        ? "Confirma a aprovação ou reaprovação do acesso de " + label + "?"
        : "Confirma a recusa da solicitação de " + label + "?";
    }
  } else {
    confirmation = blocked
      ? "Confirma o bloqueio de " + label + "? O acesso ao GAT será suspenso."
      : "Confirma o desbloqueio de " + label + "?";
  }
  if (!confirm(confirmation)) return;

  button.disabled = true;
  setMessage(adminMessage, actionType === "status" ? "Atualizando solicitação..." : "Atualizando acesso...", "info");

  try {
    if (actionType === "status") {
      await callAdminUsers("set_status", { user_id: userId, status });
      try {
        await notifyUserApproval(userId, status);
        setMessage(adminMessage, status === "approved"
          ? "Acesso aprovado/reativado e e-mail enviado."
          : (isRevokingApprovedAccess ? "Acesso revogado e e-mail enviado." : "Solicitação recusada e e-mail enviado."), "success");
      } catch (notificationError) {
        setMessage(
          adminMessage,
          (status === "approved" ? "Cadastro aprovado" : "Solicitação recusada") +
            ", mas a notificação não foi enviada: " + notificationError.message,
          "warning"
        );
      }
    } else {
      await callAdminUsers("set_blocked", { user_id: userId, blocked });
      setMessage(
        adminMessage,
        blocked ? "Usuário bloqueado com sucesso." : "Usuário desbloqueado com sucesso.",
        "success"
      );
    }
    await loadPendingUsers();
  } catch (error) {
    setMessage(adminMessage, error.message || "Não foi possível concluir a ação.", "error");
    button.disabled = false;
  }
});

supabase.auth.onAuthStateChange((event) => {
  if (event === "PASSWORD_RECOVERY") {
    passwordRecoveryMode = true;
    showRecovery("Defina sua nova senha abaixo.", "info");
  }
});

checkSession();
