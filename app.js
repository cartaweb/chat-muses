const cfg = window.CHAT_CONFIG || {};
const configured =
  cfg.SUPABASE_URL &&
  cfg.SUPABASE_PUBLISHABLE_KEY &&
  !cfg.SUPABASE_URL.includes("TU-PROYECTO") &&
  !cfg.SUPABASE_PUBLISHABLE_KEY.includes("TU_PUBLISHABLE");

const $ = (id) => document.getElementById(id);
const authView = $("authView");
const appView = $("appView");
let supabaseClient = null;
let currentUser = null;
let currentProfile = null;
let chats = [];
let activeChat = null;
let messageChannel = null;
let statusChannel = null;
let profileNames = new Map();
let chatSearchTimer = null;
let chatSearchSeq = 0;
let replyTo = null;
let messagesById = new Map();
let chatPreviews = new Map();
let previewChannel = null;
let selectedAgentFilter = "all";
const mobileQuery = window.matchMedia("(max-width: 760px)");

function setMobileView(view) {
  document.body.classList.remove("mobile-list", "mobile-chat", "mobile-status", "mobile-history");
  document.body.classList.add(`mobile-${view}`);
}
setMobileView("list");

function syncAppHeight() {
  // iOS desplaza la vista al abrir el teclado: la app se fija a la zona
  // visible real (altura + desplazamiento) para que la caja de escribir
  // quede justo encima del teclado y no arriba.
  const vv = window.visualViewport;
  const height = vv?.height || window.innerHeight;
  const top = vv?.offsetTop || 0;
  document.documentElement.style.setProperty("--app-height", `${Math.round(height)}px`);
  document.documentElement.style.setProperty("--app-top", `${Math.round(top)}px`);
  if (window.scrollY) window.scrollTo(0, 0);
}
syncAppHeight();
window.visualViewport?.addEventListener("resize", syncAppHeight);
window.visualViewport?.addEventListener("scroll", syncAppHeight);
window.addEventListener("orientationchange", () => setTimeout(syncAppHeight, 80));

if (!configured) {
  $("setupNotice").classList.remove("hidden");
} else {
  supabaseClient = window.supabase.createClient(
    cfg.SUPABASE_URL,
    cfg.SUPABASE_PUBLISHABLE_KEY
  );
}

function setText(id, text) {
  $(id).textContent = text || "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function todayInSantoDomingo() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santo_Domingo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function formatTime(value) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("es-DO", {
    timeZone: "America/Santo_Domingo",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(value));
}

function formatDate(value) {
  if (!value) return "—";
  const date = String(value).includes("T") ? new Date(value) : new Date(`${value}T12:00:00`);
  return new Intl.DateTimeFormat("es-DO", {
    timeZone: "America/Santo_Domingo",
    weekday: "long", day: "numeric", month: "long", year: "numeric"
  }).format(date);
}

function setActiveTab(tabId) {
  ["chatsTab", "statusTab", "historyTab"].forEach((id) =>
    $(id).classList.toggle("active", id === tabId));
}

function formatDuration(seconds) {
  if (seconds === null || seconds === undefined) return "—";
  const total = Number(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h} h ${m} min ${s} s`;
  if (m > 0) return `${m} min ${s} s`;
  return `${s} s`;
}

async function ensureProfile() {
  if (!currentUser) return null;
  const name = $("displayName").value.trim() || currentUser.email || "Usuario";

  let { data, error } = await supabaseClient
    .from("profiles")
    .select("*")
    .eq("id", currentUser.id)
    .maybeSingle();

  if (error) throw error;

  if (!data) {
    const inserted = await supabaseClient
      .from("profiles")
      .insert({ id: currentUser.id, display_name: name, role: "member" })
      .select("*")
      .single();
    if (inserted.error) throw inserted.error;
    data = inserted.data;
  }

  currentProfile = data;
  $("meName").textContent = data.display_name || "Chat de videos";
  $("meRole").textContent = data.role === "owner" ? "Propietario" : "Miembro";
  return data;
}

async function loadProfileNames() {
  const { data, error } = await supabaseClient
    .from("profiles")
    .select("id, display_name");
  if (!error && data) {
    profileNames = new Map(data.map((p) => [p.id, p.display_name]));
  }
}

async function fetchChats(query = "") {
  const clean = query.trim().toLowerCase().replace(/[%_,()]/g, "");
  const fields = "id, slug, name, kind, agent_can_write, invite_code, is_active";

  // Los dos chats principales siempre vienen, sin descargar los 2000 en el móvil.
  const specialPromise = supabaseClient
    .from("chats")
    .select(fields)
    .eq("is_active", true)
    .in("slug", ["instrucciones-diarias", "chat1"]);

  let listPromise;
  const exactChat = clean.match(/^chat\s*(\d{1,4})$/);
  if (exactChat) {
    listPromise = supabaseClient
      .from("chats").select(fields).eq("is_active", true)
      .eq("slug", `chat${Number(exactChat[1])}`).limit(1);
  } else if (clean) {
    listPromise = supabaseClient
      .from("chats").select(fields).eq("is_active", true)
      .or(`name.ilike.%${clean}%,slug.ilike.%${clean}%`)
      .order("name", { ascending: true }).limit(60);
  } else {
    // Primeros chats de amigos en orden numérico real: chat2..chat49.
    const firstFriendSlugs = Array.from({ length: 48 }, (_, i) => `chat${i + 2}`);
    listPromise = supabaseClient
      .from("chats").select(fields).eq("is_active", true)
      .in("slug", firstFriendSlugs);
  }

  const [special, list] = await Promise.all([specialPromise, listPromise]);
  if (special.error) throw special.error;
  if (list.error) throw list.error;

  const byId = new Map();
  [...(special.data || []), ...(list.data || [])].forEach((chat) => byId.set(chat.id, chat));
  const all = [...byId.values()];
  const priority = { "instrucciones-diarias": 0, "chat1": 1 };
  all.sort((a, b) => {
    const pa = priority[a.slug] ?? 2;
    const pb = priority[b.slug] ?? 2;
    if (pa !== pb) return pa - pb;
    return a.name.localeCompare(b.name, "es", { numeric: true });
  });
  return all;
}

function chatSubtitle(chat) {
  if (!chat) return "";
  if (chat.kind === "instruction_group") return "Jason envía los videos; jeygit no escribe aquí";
  if (chat.kind === "private_agent") return "Privado con jeygit";
  return "Chat privado";
}

function previewText(chat) {
  const preview = chatPreviews.get(chat.id);
  if (!preview?.last_body) return chatSubtitle(chat);
  if (["queued", "processing"].includes(preview.last_status) &&
      preview.last_sender_user_id === currentUser?.id &&
      (chat.slug === "instrucciones-diarias" || /^chat\d+$/.test(chat.slug))) {
    return chat.slug === "chat1" || chat.slug === "instrucciones-diarias"
      ? "jeygit está escribiendo…"
      : "está escribiendo…";
  }
  const clean = String(preview.last_body).replace(/\s+/g, " ").trim();
  const first40 = clean.slice(0, 40) + (clean.length > 40 ? "…" : "");
  return preview.last_sender_user_id === currentUser?.id ? `Tú: ${first40}` : first40;
}

async function loadPreviews() {
  const { data, error } = await supabaseClient.rpc("chat_previews");
  if (error || !data) return;
  chatPreviews = new Map(data.map((row) => [row.chat_id, row]));
  renderChatList();
}

function subscribeToPreviews() {
  if (previewChannel) supabaseClient.removeChannel(previewChannel);
  previewChannel = supabaseClient
    .channel("chat-previews")
    .on("postgres_changes",
      { event: "*", schema: "public", table: "messages" },
      async (payload) => {
        // Si estoy dentro de ese chat, queda leído al momento.
        if (activeChat?.id === payload.new.chat_id &&
            !document.body.classList.contains("mobile-list")) {
          await supabaseClient.rpc("mark_chat_read", { p_chat_id: activeChat.id });
        }
        await loadPreviews();
      })
    .subscribe();
}

function renderChatList() {
  const filtered = chats.slice(0, 60);
  $("chatList").innerHTML = filtered.map((chat) => {
    const preview = chatPreviews.get(chat.id);
    const unread = Number(preview?.unread_count || 0);
    return `
    <button class="chat-item ${activeChat?.id === chat.id ? "active" : ""}"
            data-chat-id="${chat.id}"
            data-initial="${escapeHtml((chat.name || "?").trim().charAt(0).toUpperCase())}">
      <span class="chat-item-text">
        <strong>${escapeHtml(chat.name)}</strong>
        <small class="${previewText(chat).includes("está escribiendo") ? "typing-text" : unread ? "unread-text" : ""}">${escapeHtml(previewText(chat))}</small>
      </span>
      <span class="chat-item-side">
        ${preview?.last_at ? `<small class="chat-item-time ${unread ? "unread-time" : ""}">${formatMsgTime(preview.last_at)}</small>` : ""}
        ${unread ? `<span class="unread-badge">${unread}</span>` : ""}
      </span>
    </button>`;
  }).join("") || `<p class="muted" style="padding:1rem">No hay chats visibles.</p>`;

  document.querySelectorAll(".chat-item").forEach((button) => {
    button.addEventListener("click", () => {
      const chat = chats.find((c) => c.id === button.dataset.chatId);
      if (chat) openChat(chat);
    });
  });
}

function senderName(message) {
  if (message.sender_type === "agent") return "jeygit";
  const mine = message.sender_user_id === currentUser?.id;
  return profileNames.get(message.sender_user_id) || (mine ? "Tú" : "Usuario");
}

function formatMsgTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("es-DO", {
    timeZone: "America/Santo_Domingo",
    hour: "numeric",
    minute: "2-digit"
  }).format(new Date(value));
}

function ticksHtml(message, mine) {
  if (!mine) return "";
  if (message.status === "error") return ` <span class="ticks error">!</span>`;
  if (message.status === "done" || message.status === "read")
    return ` <span class="ticks read">✓✓</span>`;
  if (message.status === "processing") return ` <span class="ticks">✓✓</span>`;
  return ` <span class="ticks">✓</span>`;
}

function quoteHtml(message) {
  const reply = message.metadata?.reply;
  if (!reply) return "";
  return `
    <div class="quote" data-quote-id="${escapeHtml(reply.reply_to_id ?? "")}">
      <strong>${escapeHtml(reply.reply_to_sender || "Mensaje")}</strong>
      <span>${escapeHtml(reply.reply_to_body || "")}</span>
    </div>`;
}

function messageHtml(message) {
  const mine = message.sender_user_id === currentUser?.id;
  const showName = activeChat?.kind === "instruction_group" && !mine;
  return `
    <article class="bubble ${mine ? "mine" : ""} ${message.sender_type === "agent" ? "agent" : ""}"
             data-message-id="${message.id}" tabindex="0"
             aria-label="Mensaje de ${escapeHtml(senderName(message))}. Desliza o pulsa Responder para citarlo.">
      ${showName ? `<strong class="sender-name">${escapeHtml(senderName(message))}</strong>` : ""}
      ${quoteHtml(message)}
      <span class="bubble-text">${escapeHtml(message.body)}</span>
      <span class="meta">${formatMsgTime(message.created_at)}${ticksHtml(message, mine)}</span>
      <button class="reply-btn" type="button" data-reply-id="${message.id}" aria-label="Responder citando este mensaje">↩</button>
    </article>
  `;
}

function dateLabel(value) {
  const key = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santo_Domingo", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date(value));
  const today = todayInSantoDomingo();
  const yesterday = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santo_Domingo", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date(Date.now() - 86400000));
  if (key === today) return "Hoy";
  if (key === yesterday) return "Ayer";
  return new Intl.DateTimeFormat("es-DO", {
    timeZone: "America/Santo_Domingo", day: "numeric", month: "long", year: "numeric"
  }).format(new Date(value));
}

function setReply(message) {
  replyTo = message || null;
  const bar = $("replyBar");
  if (!replyTo) {
    bar.classList.add("hidden");
    return;
  }
  $("replySender").textContent = senderName(replyTo);
  $("replyBody").textContent = replyTo.body;
  bar.classList.remove("hidden");
  $("messageInput").focus();
}

function bindMessageGestures() {
  document.querySelectorAll(".bubble[data-message-id]").forEach((bubble) => {
    const message = messagesById.get(Number(bubble.dataset.messageId));
    if (!message) return;
    bubble.querySelector(".reply-btn")?.addEventListener("click", (event) => {
      event.stopPropagation();
      setReply(message);
    });
    bubble.addEventListener("dblclick", () => setReply(message));
    bubble.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      setReply(message);
    });
    // Deslizar a la derecha para citar, como en WhatsApp.
    let startX = null;
    let startY = null;
    bubble.addEventListener("touchstart", (event) => {
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
    }, { passive: true });
    bubble.addEventListener("touchmove", (event) => {
      if (startX === null) return;
      const dx = event.touches[0].clientX - startX;
      const dy = Math.abs(event.touches[0].clientY - startY);
      if (dx > 0 && dy < 40) {
        bubble.style.transform = `translateX(${Math.min(dx, 72)}px)`;
      }
    }, { passive: true });
    bubble.addEventListener("touchend", (event) => {
      const dx = startX === null ? 0 : event.changedTouches[0].clientX - startX;
      bubble.style.transform = "";
      startX = null;
      startY = null;
      if (dx > 56) setReply(message);
    });
    bubble.querySelector(".quote")?.addEventListener("click", (event) => {
      const target = document.querySelector(
        `.bubble[data-message-id="${event.currentTarget.dataset.quoteId}"]`);
      if (target) {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.classList.add("flash");
        setTimeout(() => target.classList.remove("flash"), 1200);
      }
    });
  });
}

async function loadMessages() {
  if (!activeChat) return;
  const { data, error } = await supabaseClient
    .from("messages")
    .select("*")
    .eq("chat_id", activeChat.id)
    .order("created_at", { ascending: false })
    .limit(120);

  if (error) {
    $("messages").innerHTML = `<p class="message">${escapeHtml(error.message)}</p>`;
    return;
  }

  const ordered = [...data].reverse();
  messagesById = new Map(ordered.map((m) => [m.id, m]));
  let lastLabel = "";
  const parts = [];
  for (const message of ordered) {
    const label = dateLabel(message.created_at);
    if (label !== lastLabel) {
      parts.push(`<div class="date-chip">${escapeHtml(label)}</div>`);
      lastLabel = label;
    }
    parts.push(messageHtml(message));
  }
  $("messages").innerHTML = parts.join("") ||
    `<p class="muted">Todavía no hay mensajes en este chat.</p>`;
  bindMessageGestures();
  $("messages").scrollTop = $("messages").scrollHeight;
}

function subscribeToMessages() {
  if (messageChannel) supabaseClient.removeChannel(messageChannel);
  if (!activeChat) return;

  messageChannel = supabaseClient
    .channel(`messages-${activeChat.id}`)
    .on(
      "postgres_changes",
      {
        event: "*",
        schema: "public",
        table: "messages",
        filter: `chat_id=eq.${activeChat.id}`
      },
      () => loadMessages()
    )
    .subscribe();
}

async function openChat(chat) {
  activeChat = chat;
  setActiveTab("chatsTab");
  $("chatListPanel").classList.remove("hidden");
  $("chatPanel").classList.remove("hidden");
  $("statusPanel").classList.add("hidden");
  $("historyPanel").classList.add("hidden");
  setMobileView("chat");
  $("chatTitle").textContent = chat.name;
  $("chatSubtitle").textContent = chatSubtitle(chat);
  $("chatAvatar").textContent = (chat.name || "?").trim().charAt(0).toUpperCase();
  setReply(null);

  const canCopyInvite =
    currentProfile?.role === "owner" &&
    chat.kind === "private_friend" &&
    chat.invite_code;
  $("copyInviteBtn").classList.toggle("hidden", !canCopyInvite);

  renderChatList();
  await loadMessages();
  subscribeToMessages();
  await supabaseClient.rpc("mark_chat_read", { p_chat_id: chat.id });
  await loadPreviews();
}

function showChatPanel() {
  setActiveTab("chatsTab");
  $("chatListPanel").classList.remove("hidden");
  $("chatPanel").classList.remove("hidden");
  $("statusPanel").classList.add("hidden");
  $("historyPanel").classList.add("hidden");
  setMobileView("list");
}

async function showStatusPanel() {
  setActiveTab("statusTab");
  $("chatListPanel").classList.add("hidden");
  $("chatPanel").classList.add("hidden");
  $("statusPanel").classList.remove("hidden");
  $("historyPanel").classList.add("hidden");
  setMobileView("status");
  await loadStatus();
}

async function showHistoryPanel() {
  setActiveTab("historyTab");
  $("chatListPanel").classList.add("hidden");
  $("chatPanel").classList.add("hidden");
  $("statusPanel").classList.add("hidden");
  $("historyPanel").classList.remove("hidden");
  setMobileView("history");
  await loadHistory();
}

function isScheduledTask(task, today) {
  return task.status === "not_started" &&
    (task.task_date > today ||
      (task.scheduled_start_at && new Date(task.scheduled_start_at) > new Date()));
}

function historyCardHtml(task, complications, actions, videos, today) {
  const labels = {
    not_started: "Aún no se ha hecho",
    running: "Se está haciendo",
    completed: "Se hizo",
    error: "Error no resuelto"
  };
  const scheduled = isScheduledTask(task, today);
  const cls = scheduled || task.status === "not_started" ? "opaque" : task.status;
  const badge = scheduled ? "Programada" : (labels[task.status] || task.status);
  const when = task.scheduled_start_at
    ? `${formatDate(task.scheduled_start_at)} · ${formatTime(task.scheduled_start_at)}`
    : formatDate(task.task_date);
  const compHtml = complications.length ? `
    <details class="detail-box">
      <summary>Hubo complicaciones (${complications.length}) — tocar para ver detalle</summary>
      <ul>${complications.map((item) => `<li><strong>${escapeHtml(item.title)}</strong>${item.resolved ? " · resuelta" : " · sin resolver"}${item.detail ? `<br>${escapeHtml(item.detail)}` : ""}</li>`).join("")}</ul>
    </details>` : `<p class="muted">Sin complicaciones registradas.</p>`;
  const actionsHtml = actions.length ? `
    <section><h3>Likes y comentarios</h3><ul class="actions">
      ${actions.map((a) => `<li><strong>${a.action_type === "like" ? "Like" : "Comentario"}:</strong> ${escapeHtml(a.video_title || "Video")}${a.channel_name ? ` — ${escapeHtml(a.channel_name)}` : ""}${a.video_url ? ` · <a href="${escapeHtml(a.video_url)}" target="_blank" rel="noopener">Ver video</a>` : ""}${a.comment_text ? `<br>“${escapeHtml(a.comment_text)}”` : ""}</li>`).join("")}
    </ul></section>` : "";
  const videosHtml = videos.length ? `
    <section><h3>Videos vistos (${videos.length})</h3><ol class="history-videos">
      ${videos.map((v) => `<li><strong>${escapeHtml(v.video_title)}</strong> — ${escapeHtml(v.channel_name)}</li>`).join("")}
    </ol></section>` : "";
  return `
  <article class="task-card history-card ${cls}">
    <div class="card-top">
      <span class="badge">${escapeHtml(badge)}</span>
      <span class="agent-badge">${escapeHtml(task.agent_chat || "chat1")}</span>
      <span class="muted">${escapeHtml(when)}</span>
    </div>
    <h2>${escapeHtml(task.niche ? `Investigación: ${task.niche}` : "Tarea diaria de videos")}</h2>
    <dl>
      <div><dt>Programada</dt><dd>${task.scheduled_start_at ? `${formatDate(task.scheduled_start_at)} · ${formatTime(task.scheduled_start_at)}` : "—"}</dd></div>
      <div><dt>Inicio</dt><dd>${formatTime(task.started_at)}</dd></div>
      <div><dt>Final</dt><dd>${formatTime(task.finished_at)}</dd></div>
      <div><dt>Duración</dt><dd>${formatDuration(task.duration_seconds)}</dd></div>
      <div><dt>Cuenta de YouTube</dt><dd>${escapeHtml(task.youtube_account_email || "—")}</dd></div>
    </dl>
    ${task.summary ? `<p class="summary">${escapeHtml(task.summary)}</p>` : ""}
    ${compHtml}${actionsHtml}${videosHtml}
  </article>`;
}

function agentNumber(agent) {
  const match = String(agent || "").match(/(\d+)$/);
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER;
}
function sortAgents(agents) {
  return [...new Set(agents)].sort((a, b) =>
    agentNumber(a) - agentNumber(b) || String(a).localeCompare(String(b)));
}
function taskAgent(task) { return task.agent_chat || "chat1"; }
// Chips Todos/chat1/chat2/... arriba de Estado e Historial. Solo aparecen
// cuando hay 2+ agentes (o un filtro activo), para no meter ruido hoy.
function renderAgentFilter(containerId, agents, reload) {
  const box = $(containerId);
  if (!box) return;
  const list = sortAgents(agents);
  if (selectedAgentFilter !== "all" && !list.includes(selectedAgentFilter)) {
    list.push(selectedAgentFilter);
  }
  if (list.length < 2 && selectedAgentFilter === "all") {
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }
  box.classList.remove("hidden");
  box.innerHTML = ["all", ...sortAgents(list)].map((agent) =>
    `<button type="button" class="agent-chip ${selectedAgentFilter === agent ? "active" : ""}" data-agent="${escapeHtml(agent)}">${agent === "all" ? "Todos" : escapeHtml(agent)}</button>`
  ).join("");
  box.querySelectorAll(".agent-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      selectedAgentFilter = chip.dataset.agent;
      reload();
    });
  });
}
function matchesAgentFilter(task) {
  return selectedAgentFilter === "all" || taskAgent(task) === selectedAgentFilter;
}

async function loadHistory() {
  const today = todayInSantoDomingo();
  setText("historyMessage", "Cargando historial...");
  const [tasksRes, compRes, actionsRes, videosRes] = await Promise.all([
    supabaseClient.from("daily_task_cards").select("*")
      .order("task_date", { ascending: false })
      .order("created_at", { ascending: false }),
    supabaseClient.from("task_complications").select("*").order("created_at", { ascending: true }),
    supabaseClient.from("task_actions").select("*").order("created_at", { ascending: true }),
    supabaseClient.from("watched_videos").select("*").order("watched_at", { ascending: true })
  ]);
  const error = tasksRes.error || compRes.error || actionsRes.error || videosRes.error;
  if (error) {
    setText("historyMessage", error.message);
    $("historyList").innerHTML = "";
    return;
  }
  setText("historyMessage", "");
  const groupByTask = (rows) => {
    const map = new Map();
    (rows || []).forEach((row) => {
      if (!map.has(row.task_id)) map.set(row.task_id, []);
      map.get(row.task_id).push(row);
    });
    return map;
  };
  const compByTask = groupByTask(compRes.data);
  const actionsByTask = groupByTask(actionsRes.data);
  const videosByTask = groupByTask(videosRes.data);
  const allTasks = tasksRes.data || [];
  renderAgentFilter("historyAgentFilter", allTasks.map(taskAgent), loadHistory);
  const tasks = allTasks.filter(matchesAgentFilter);
  const scheduled = tasks.filter((t) => isScheduledTask(t, today))
    .sort((a, b) => String(a.scheduled_start_at || a.task_date).localeCompare(String(b.scheduled_start_at || b.task_date)));
  const todays = tasks.filter((t) => !isScheduledTask(t, today) && t.task_date === today);
  const past = tasks.filter((t) => !isScheduledTask(t, today) && t.task_date < today);
  const section = (title, list) => list.length
    ? `<h3 class="history-group-title">${title}</h3>` + list.map((t) =>
        historyCardHtml(t, compByTask.get(t.id) || [], actionsByTask.get(t.id) || [], videosByTask.get(t.id) || [], today)).join("")
    : "";
  $("historyList").innerHTML =
    section("Programados", scheduled) + section("Hoy", todays) + section("Días pasados", past) ||
    (selectedAgentFilter === "all"
      ? `<p class="muted">Todavía no hay tarjetas en el historial.</p>`
      : `<p class="muted">Todavía no hay tarjetas de ${escapeHtml(selectedAgentFilter)} en el historial.</p>`);
}

async function downloadWatchedTxt() {
  setText("historyMessage", "Preparando la lista...");
  const all = [];
  const pageSize = 1000;
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabaseClient
      .from("watched_videos")
      .select("task_date, niche, video_title, channel_name, watched_at")
      .order("watched_at", { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) return setText("historyMessage", error.message);
    all.push(...data);
    if (data.length < pageSize) break;
  }
  const lines = ["VIDEOS VISTOS — TÍTULO Y CANAL", `Total: ${all.length}`, ""];
  let currentDate = "";
  all.forEach((video, index) => {
    if (video.task_date !== currentDate) {
      currentDate = video.task_date;
      lines.push(`== ${formatDate(currentDate)} ==`, "");
    }
    lines.push(`${index + 1}. Título: ${video.video_title}`);
    lines.push(`   Canal: ${video.channel_name}`, "");
  });
  if (!all.length) lines.push("Todavía no hay videos vistos registrados.");
  const blob = new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "videos-vistos-titulo-y-canal.txt";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  setText("historyMessage", `Lista descargada: ${all.length} video(s).`);
}

async function loadStatus() {
  const today = todayInSantoDomingo();
  $("statusDate").textContent = today;
  const wrap = $("statusWrap");

  const [tasksRes, compRes, actionsRes, videosRes] = await Promise.all([
    supabaseClient.from("daily_task_cards").select("*")
      .eq("task_date", today)
      .order("agent_chat", { ascending: true })
      .order("created_at", { ascending: false }),
    supabaseClient.from("task_complications").select("*").order("created_at", { ascending: true }),
    supabaseClient.from("task_actions").select("*").order("created_at", { ascending: true }),
    supabaseClient.from("watched_videos").select("*").order("watched_at", { ascending: true })
  ]);
  const error = tasksRes.error || compRes.error || actionsRes.error || videosRes.error;
  if (error) {
    wrap.innerHTML = `<article class="task-card error"><p class="summary">${escapeHtml(error.message)}</p></article>`;
    return;
  }
  const groupByTask = (rows) => {
    const map = new Map();
    (rows || []).forEach((row) => {
      if (!map.has(row.task_id)) map.set(row.task_id, []);
      map.get(row.task_id).push(row);
    });
    return map;
  };
  const compByTask = groupByTask(compRes.data);
  const actionsByTask = groupByTask(actionsRes.data);
  const videosByTask = groupByTask(videosRes.data);
  // Una tarjeta de hoy por agente (chat1, chat2, ...): la más reciente de cada uno.
  const byAgent = new Map();
  (tasksRes.data || []).forEach((task) => {
    const agent = task.agent_chat || "chat1";
    if (!byAgent.has(agent)) byAgent.set(agent, task);
  });
  const agents = sortAgents([...byAgent.keys()]);
  renderAgentFilter("statusAgentFilter", agents, loadStatus);
  const visibleAgents = agents.filter((agent) =>
    selectedAgentFilter === "all" || agent === selectedAgentFilter);
  if (!agents.length) {
    wrap.innerHTML = `
      <article class="task-card opaque status-card">
        <div class="card-top"><span class="badge">Aún no se ha hecho</span></div>
        <h2>Tarea diaria de videos</h2>
        <p class="summary">Todavía no hay una tarea registrada para hoy.</p>
        <p class="muted" style="font-size:.8rem;margin:.35rem 0 0">Toca esta tarjeta para ver el historial de todos los días.</p>
      </article>`;
  } else if (!visibleAgents.length) {
    wrap.innerHTML = `
      <article class="task-card opaque status-card">
        <div class="card-top"><span class="badge">Sin tarjeta hoy</span>
        <span class="agent-badge">${escapeHtml(selectedAgentFilter)}</span></div>
        <h2>Tarea diaria de videos</h2>
        <p class="summary">${escapeHtml(selectedAgentFilter)} todavía no tiene una tarea registrada para hoy.</p>
        <p class="muted" style="font-size:.8rem;margin:.35rem 0 0">Toca esta tarjeta para ver el historial de todos los días.</p>
      </article>`;
  } else {
    wrap.innerHTML = visibleAgents.map((agent) => {
      const task = byAgent.get(agent);
      return historyCardHtml(task, compByTask.get(task.id) || [],
        actionsByTask.get(task.id) || [], videosByTask.get(task.id) || [], today)
        .replace('class="task-card history-card', 'class="task-card history-card status-card');
    }).join("");
  }
  wrap.querySelectorAll(".status-card").forEach((card) => {
    card.addEventListener("click", (event) => {
      if (event.target.closest("a, details, button")) return;
      showHistoryPanel();
    });
  });
}

function subscribeToStatus() {
  if (statusChannel) supabaseClient.removeChannel(statusChannel);
  statusChannel = supabaseClient
    .channel("daily-status")
    .on("postgres_changes", { event: "*", schema: "public", table: "daily_tasks" }, () => { if (!$("statusPanel").classList.contains("hidden")) loadStatus(); if (!$("historyPanel").classList.contains("hidden")) loadHistory(); })
    .on("postgres_changes", { event: "*", schema: "public", table: "task_actions" }, () => { if (!$("statusPanel").classList.contains("hidden")) loadStatus(); if (!$("historyPanel").classList.contains("hidden")) loadHistory(); })
    .on("postgres_changes", { event: "*", schema: "public", table: "task_complications" }, () => { if (!$("statusPanel").classList.contains("hidden")) loadStatus(); if (!$("historyPanel").classList.contains("hidden")) loadHistory(); })
    .on("postgres_changes", { event: "*", schema: "public", table: "watched_videos" }, () => { if (!$("historyPanel").classList.contains("hidden")) loadHistory(); })
    .subscribe();
}

async function enterApp(user) {
  currentUser = user;
  authView.classList.add("hidden");
  appView.classList.remove("hidden");
  await ensureProfile();
  await loadProfileNames();
  chats = await fetchChats($("chatSearch")?.value || "");
  renderChatList();
  await loadPreviews();
  subscribeToPreviews();
  subscribeToStatus();

  const first =
    chats.find((chat) => chat.slug === "instrucciones-diarias") || chats[0];
  if (mobileQuery.matches) {
    setMobileView("list");
    if (first) {
      activeChat = first;
      $("chatTitle").textContent = first.name;
      $("chatSubtitle").textContent = chatSubtitle(first);
      renderChatList();
    }
  } else if (first) {
    await openChat(first);
  }
}

async function init() {
  if (!configured) return;
  const { data } = await supabaseClient.auth.getSession();
  if (data.session?.user) await enterApp(data.session.user);

  supabaseClient.auth.onAuthStateChange(async (_event, session) => {
    if (session?.user && session.user.id !== currentUser?.id) {
      await enterApp(session.user);
    }
    if (!session) {
      currentUser = null;
      appView.classList.add("hidden");
      authView.classList.remove("hidden");
    }
  });
}

$("loginBtn").addEventListener("click", async () => {
  if (!configured) return setText("authMessage", "Primero conecta Supabase en config.js.");
  const { error } = await supabaseClient.auth.signInWithPassword({
    email: $("email").value.trim(),
    password: $("password").value
  });
  setText("authMessage", error ? error.message : "Entrando...");
});

$("replyCancelBtn").addEventListener("click", () => setReply(null));

$("logoutBtn").addEventListener("click", async () => {
  await supabaseClient.auth.signOut();
});

$("chatSearch").addEventListener("input", () => {
  clearTimeout(chatSearchTimer);
  const seq = ++chatSearchSeq;
  chatSearchTimer = setTimeout(async () => {
    try {
      const found = await fetchChats($("chatSearch").value);
      if (seq !== chatSearchSeq) return;
      chats = found;
      renderChatList();
    } catch (error) {
      if (seq === chatSearchSeq) setText("toolMessage", error.message);
    }
  }, 260);
});
$("backToChatsBtn").addEventListener("click", showChatPanel);
$("backFromStatusBtn").addEventListener("click", showChatPanel);
$("backFromHistoryBtn").addEventListener("click", showStatusPanel);
$("openChatBtn").addEventListener("click", async () => {
  const privateChat = chats.find((chat) => chat.slug === "chat1");
  if (privateChat) await openChat(privateChat);
});
$("downloadTxtBtn").addEventListener("click", downloadWatchedTxt);

function autoGrowComposer() {
  const input = $("messageInput");
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
}
$("messageInput").addEventListener("input", autoGrowComposer);
$("messageInput").addEventListener("focus", () => {
  setTimeout(() => { $("messages").scrollTop = $("messages").scrollHeight; }, 250);
});
$("messageInput").addEventListener("keydown", (event) => {
  // En computadora Enter envía; en móvil Enter hace salto de línea.
  if (event.key === "Enter" && !event.shiftKey && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    event.preventDefault();
    $("composer").requestSubmit();
  }
});
$("chatsTab").addEventListener("click", showChatPanel);
$("statusTab").addEventListener("click", showStatusPanel);
$("historyTab").addEventListener("click", showHistoryPanel);
$("refreshStatusBtn").addEventListener("click", loadStatus);


$("composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeChat || !currentUser) return;
  const body = $("messageInput").value.trim();
  if (!body) return;

  const wakesAgent = activeChat.slug === "instrucciones-diarias" || /^chat\d+$/.test(activeChat.slug);
  const { error } = await supabaseClient.from("messages").insert({
    chat_id: activeChat.id,
    sender_user_id: currentUser.id,
    sender_type: "user",
    message_type: activeChat.kind === "instruction_group" ? "instruction" : "text",
    body,
    status: wakesAgent ? "queued" : "read",
    metadata: replyTo ? {
      reply: {
        reply_to_id: replyTo.id,
        reply_to_sender: senderName(replyTo),
        reply_to_body: String(replyTo.body || "").slice(0, 300)
      }
    } : {}
  });

  if (error) {
    alert(error.message);
    return;
  }
  $("messageInput").value = "";
  setReply(null);
  autoGrowComposer();
  await loadMessages();
  await loadPreviews();
});

$("claimBtn").addEventListener("click", async () => {
  const code = $("claimCode").value.trim();
  if (!code) return setText("toolMessage", "Escribe el código de propietario.");
  const { error } = await supabaseClient.rpc("claim_owner", {
    p_claim_code: code,
    p_display_name: $("displayName").value.trim() || "Jason"
  });
  if (error) return setText("toolMessage", error.message);
  setText("toolMessage", "Cuenta reclamada como propietario.");
  await ensureProfile();
  chats = await fetchChats($("chatSearch")?.value || "");
  renderChatList();
  if (!$("statusPanel").classList.contains("hidden")) await loadStatus();
});

$("joinBtn").addEventListener("click", async () => {
  const code = $("inviteCode").value.trim();
  if (!code) return setText("toolMessage", "Escribe el código de invitación.");
  const { data, error } = await supabaseClient.rpc("join_chat_by_invite", {
    p_invite_code: code,
    p_display_name: $("displayName").value.trim() || "Amigo"
  });
  if (error) return setText("toolMessage", error.message);
  setText("toolMessage", `Entraste a ${data.name}.`);
  chats = await fetchChats($("chatSearch")?.value || "");
  renderChatList();
  const chat = chats.find((c) => c.id === data.chat_id);
  if (chat) await openChat(chat);
});

$("copyInviteBtn").addEventListener("click", async () => {
  if (!activeChat?.invite_code) return;
  await navigator.clipboard.writeText(activeChat.invite_code);
  $("copyInviteBtn").textContent = "Copiado";
  setTimeout(() => $("copyInviteBtn").textContent = "Copiar invitación", 1400);
});

init().catch((error) => setText("authMessage", error.message));
