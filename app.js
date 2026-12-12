"use strict";
const rawStatus = "https://raw.githubusercontent.com/areg06/low-bridge-studio/main/data/status.json";
const repositoryStatus = "https://api.github.com/repos/areg06/low-bridge-studio/contents/data/status.json";
let lastRepositoryRead = 0;
const fallbackStatus = new URL("data/status.json", document.baseURI);
const publicReport = new URL("reports/first-player-journey.html", document.baseURI);
const $ = id => document.getElementById(id);
let snapshot;
let refreshing = false;
let reportAvailable = false;
let lastReportProbe = 0;

function timestamp(value) {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function shortAge(time, now) {
  if (time === null) return "Awaiting update";
  const minutes = Math.floor(Math.max(0, now - time) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + (minutes === 1 ? " minute ago" : " minutes ago");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? " day ago" : " days ago");
}

const displayDate = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short"
});

function signal(data, now) {
  const time = timestamp(data.heartbeatAt);
  const limit = Number.isInteger(data.staleAfterSeconds) && data.staleAfterSeconds > 29
    ? Math.min(data.staleAfterSeconds, 86400) : 900;
  if (data.state === "stopped") return ["halted", "Studio stopped", data.stopReason || "The director stopped production."];
  if (time === null || time > now + 300000) return ["unknown", "Studio state unknown", "Waiting for a reliable check-in from the studio."];
  if (now - time > limit * 1000) return ["late", "Check-in overdue", "The studio missed its check-in. Its current working state is unknown."];
  if (data.state === "running") return ["live", "Studio is running", data.phase || "The team is working on the iPhone game."];
  if (data.state === "idle") return ["idle", "Studio is idle", data.phase || "The studio is ready for its next assignment."];
  return ["unknown", "Studio state unknown", data.phase || "The studio could not confirm its current state."];
}

function renderTasks(key, records) {
  const list = $(key + "-list");
  const tasks = Array.isArray(records) ? records.filter(item => item && typeof item === "object").slice(0,12) : [];
  $(key + "-count").textContent = String(tasks.length);
  const fragment = new DocumentFragment();
  for (const task of tasks) {
    const li = document.createElement("li");
    const heading = document.createElement("h3");
    heading.className = "item-title";
    const title = typeof task.title === "string" ? task.title : "Studio task";
    if (Number.isSafeInteger(task.githubIssue) && task.githubIssue > 0) {
      const link = document.createElement("a");
      link.href = "https://github.com/areg06/low-bridge-studio/issues/" + task.githubIssue;
      link.textContent = title;
      heading.append(link);
    } else {
      heading.textContent = title;
    }
    li.append(heading);
    if (key === "up-next" && typeof task.summary === "string" && task.summary.trim()) {
      const summary = document.createElement("p");
      summary.className = "item-summary";
      summary.textContent = task.summary;
      li.append(summary);
    }
    const meta = document.createElement("p");
    meta.className = "item-meta";
    const time = timestamp(task.updatedAt);
    const status = typeof task.status === "string" ? task.status.replaceAll("_"," ").replace(/^./, c => c.toUpperCase()) : "";
    for (const part of [task.role, status, time === null ? "" : displayDate.format(time)]) {
      if (typeof part !== "string" || !part.trim()) continue;
      const span = document.createElement("span");
      span.textContent = part;
      meta.append(span);
    }
    if (meta.childNodes.length) li.append(meta);
    fragment.append(li);
  }
  if (!tasks.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    const emptyText = {current:"No current tasks reported.", completed:"No completed tasks in this update.", "up-next":"No upcoming player changes are listed in this check-in."};
    empty.textContent = emptyText[key];
    fragment.append(empty);
  }
  list.replaceChildren(fragment);
}

const lanes = [
  {id:"active", label:"In progress", empty:"No agents are working on a card."},
  {id:"queued", label:"Queued", empty:"The queue is clear."},
  {id:"review", label:"In review", empty:"No handoffs are waiting for review."},
  {id:"blocked", label:"Blocked", empty:"No blocked tasks."},
  {id:"done", label:"Done", empty:"No completed tasks yet."}
];
const taskStates = {
  working:["active","Working"], awaiting_worker:["queued","Awaiting worker"],
  in_progress:["queued","Assigned"], todo:["queued","Ready"], backlog:["queued","Backlog"],
  in_review:["review","Review"], blocked:["blocked","Blocked"], done:["done","Completed"]
};
const ownerStyles = {
  "Studio Producer":["SP","sand"],"Mobile Gameplay & Levels Developer":["GP","green"],
  "Mobile UI & Accessibility Developer":["UI","blue"],"Mobile Game UX Designer":["UX","lilac"],
  "Game & UX Designer":["GD","lilac"],"QA & Playtest Lead":["QA","rose"],
  "Mobile Games Researcher":["GR","aqua"],"Game Economy & Monetization Designer":["GE","sand"],
  "Unity Developer":["UD","teal"],"iPhone UX Examiner":["UX","rose"]
};
const shown = new Map();
let boardCards = [];
let boardSignature;
let boardSignal;
let completeBoard = false;
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function avatar(name) {
  const [initials, color] = ownerStyles[name] || [name.split(/\s+/).slice(0,2).map(s => s[0]).join("").toUpperCase(),"neutral"];
  const span = element("span","avatar " + color,initials);
  span.setAttribute("aria-hidden","true");
  return span;
}
function initializeLists() {
  const columns = document.createDocumentFragment();
  for (const lane of lanes) {
    $("lane-select").add(new Option(lane.label,lane.id));
    const section = element("section","lane " + lane.id);
    section.id = "lane-" + lane.id;
    section.setAttribute("aria-labelledby","heading-" + lane.id);
    const header = element("header","lane-head");
    const label = element("h2","",lane.label);
    label.id = "heading-" + lane.id;
    const count = element("span","lane-count","—");
    header.append(label,count);
    section.append(header,element("ul","cards"),element("div","lane-end"));
    columns.append(section);
  }
  $("lanes").replaceChildren(columns);
}
function taskCard(task, open) {
  const item = element("li","task");
  const detail = element("details");
  detail.dataset.key = task.key;
  detail.open = open;
  const summary = element("summary");
  const statusName = task.status === "working" && boardSignal !== "live" ? "Last reported working" : taskStates[task.status][1];
  const top = element("span","card-top");
  top.append(element("span","card-stage",task.stage || statusName),element("span","chevron","⌄"));
  top.lastChild.setAttribute("aria-hidden","true");
  const title = element("strong","card-title",task.title);
  const owner = element("span","card-owner");
  owner.append(avatar(task.owner),element("span","",task.owner));
  summary.append(top,title,owner);
  detail.append(summary);
  const extra = element("div","card-detail");
  extra.append(element("p","",statusName));
  if (task.summary) extra.append(element("p","",task.summary));
  const time = timestamp(task.updatedAt);
  if (time !== null) {
    const stamp = element("time","","Updated " + displayDate.format(time));
    stamp.dateTime = task.updatedAt; extra.append(stamp);
  }
  if (Number.isSafeInteger(task.githubIssue) && task.githubIssue > 0) {
    const link = element("a","","Open request #" + task.githubIssue + " ↗");
    link.href = "https://github.com/areg06/low-bridge-studio/issues/" + task.githubIssue;
    extra.append(link);
  }
  detail.append(extra); item.append(detail); return item;
}
function renderLists() {
  const pick = $("owner").value;
  const focus = document.activeElement;
  const focusKey = focus?.closest("details")?.dataset.key;
  const focusLane = focus?.closest(".lane")?.id;
  const open = new Set([...$("lanes").querySelectorAll("details[open]")].map(el => el.dataset.key));
  for (const lane of lanes) {
    const section = $("lane-" + lane.id);
    const tasks = boardCards.filter(t => taskStates[t.status][0] === lane.id && (!pick || t.owner === pick));
    section.querySelector(".lane-count").textContent = String(tasks.length);
    const limit = shown.get(lane.id) || 6;
    const list = section.querySelector("ul");
    list.replaceChildren(...tasks.slice(0,limit).map(t => taskCard(t,open.has(t.key))));
    if (!tasks.length) {
      const empty = pick ? "No matching tasks." : lane.empty;
      list.append(element("li","empty-card",!completeBoard && !boardCards.length ? "Awaiting studio data." : empty));
    }
    const footer = section.querySelector(".lane-end");
    footer.replaceChildren();
    if (tasks.length > limit) {
      const more = element("button","show-more","Show more (" + (tasks.length-limit) + ")");
      more.type = "button";
      more.onclick = () => {
        shown.set(lane.id,limit+8); renderLists();
        list.children[limit]?.querySelector("summary")?.focus({preventScroll:true});
      };
      footer.append(more);
    }
  }
  if (focusKey) {
    const card = [...$("lanes").querySelectorAll("details")].find(el => el.dataset.key === focusKey);
    card?.querySelector(focus.tagName === "A" ? "a" : "summary")?.focus({preventScroll:true});
  } else if (focusLane && focus.classList.contains("show-more")) {
    $(focusLane).querySelector(".show-more")?.focus({preventScroll:true});
  }
}
function updateBoard(data, state) {
  const all = Array.isArray(data.board);
  const input = all ? data.board : [...(data.current || []),...(data.completed || [])];
  const signature = JSON.stringify([all,input,state]);
  if (boardSignature === signature) return;
  boardSignature = signature; boardSignal = state; completeBoard = all;
  boardCards = input.filter(t => t && Object.hasOwn(taskStates,t.status) && typeof t.title === "string").map((t,i) => ({
    ...t, key:t.key || "snapshot-" + i, owner:t.owner || t.role || "Unassigned"
  }));
  const owners = [...new Set(boardCards.map(t => t.owner))].sort();
  const filter = $("owner"), previous = filter.value;
  filter.replaceChildren(new Option("Everyone",""),...owners.map(name => new Option(name,name)));
  if (owners.includes(previous)) filter.value = previous;
  const workers = $("workers");
  workers.replaceChildren();
  if (state === "live") {
    for (const name of new Set(boardCards.filter(t => t.status === "working").map(t => t.owner))) {
      const btn = element("button","worker",name);
      btn.type = "button"; btn.prepend(avatar(name)); btn.title = "Show tasks for " + name;
      btn.onclick = () => { filter.value = name; shown.clear(); renderLists(); };
      workers.append(btn);
    }
  }
  if (!workers.childElementCount) workers.textContent = state === "idle" ? "No active agents" :
    state === "halted" ? "Paused" : state === "live" && data.runtime?.build === "building" ? "Native build running" : "No confirmed activity";
  renderLists();
}
initializeLists();
$("owner").addEventListener("change",() => { shown.clear(); renderLists(); });
$("lane-select").addEventListener("change",() => {
  const wrap = $("lanes"), section = $("lane-" + $("lane-select").value);
  wrap.scrollLeft += section.getBoundingClientRect().left - wrap.getBoundingClientRect().left;
});
$("lanes").addEventListener("scroll", () => {
  const wrap = $("lanes"), left = wrap.getBoundingClientRect().left;
  const nearest = lanes.reduce((best,lane) =>
    Math.abs($("lane-" + lane.id).getBoundingClientRect().left - left) <
    Math.abs($("lane-" + best.id).getBoundingClientRect().left - left) ? lane : best);
  $("lane-select").value = nearest.id;
},{passive:true});
$("refresh").addEventListener("click",refresh);

function render(data, tasksChanged) {
  const now = Date.now();
  const [state,title,phase] = signal(data, now);
  document.body.className = state;
  if ($("signal-title").textContent !== title) $("signal-title").textContent = title;
  $("phase").textContent = phase;
  const checked = timestamp(data.heartbeatAt);
  $("heartbeat").textContent = shortAge(checked,now);
  if (checked !== null) {
    $("heartbeat").dateTime = data.heartbeatAt;
    $("heartbeat").title = displayDate.format(checked);
  }
  if (tasksChanged || state !== boardSignal) updateBoard(data,state);
  if (!tasksChanged) return;
  renderTasks("up-next", data.upNext);
  const runtime = data.runtime || {};
  const signals = [];
  if (runtime.service === "online") signals.push("Production service online");
  if (runtime.service === "offline") signals.push("Production service offline");
  if (runtime.build === "building") signals.push("iPhone build compiling");
  if (runtime.nativeInput === "reserved") signals.push("iPhone test lane reserved");
  if (runtime.installation === "awaiting_qa") signals.push("Automatic installs await release QA");
  const installed = timestamp(runtime.installedAt);
  if (installed !== null) {
    const releaseTitle = typeof runtime.installedTitle === "string" ? " · "+runtime.installedTitle : "";
    signals.push("Last installed on iPhone simulator "+displayDate.format(installed)+releaseTitle);
  }
  $("native-runtime").textContent = signals.join(" · ");
}

async function getSnapshot(url, headers = {}) {
  const requestUrl = new URL(url);
  requestUrl.searchParams.set("v", String(Math.floor(Date.now()/30000)));
  const result = await fetch(requestUrl, {headers,cache:"no-store",signal:AbortSignal.timeout(10000),credentials:"omit"});
  if (!result.ok) throw new Error("Status unavailable");
  const data = await result.json();
  if (data?.schemaVersion !== 1 || !["running","idle","unknown","stopped"].includes(data.state)) throw new Error("Unrecognized status");
  return data;
}

async function checkReport() {
  if (reportAvailable || Date.now()-lastReportProbe < 300000) return;
  lastReportProbe = Date.now();
  try {
    const manifest = new URL("data/availability.json", document.baseURI);
    manifest.searchParams.set("v", String(Math.floor(Date.now()/300000)));
    const availability = await fetch(manifest, {cache:"no-store",signal:AbortSignal.timeout(8000)});
    if (!availability.ok || !(await availability.json()).playerReport) return;
    const response = await fetch(publicReport, {method:"HEAD",cache:"no-store",signal:AbortSignal.timeout(8000)});
    reportAvailable = response.ok && (response.headers.get("content-type") || "").includes("text/html");
    if (reportAvailable) $("report").hidden = false;
  } catch { /* A later page refresh retries report discovery. */ }
}

async function refresh() {
  if (refreshing || document.hidden) return;
  refreshing = true;
  $("refresh").disabled = true;
  try {
    let data;
    try { data = await getSnapshot(rawStatus); } catch { data = await getSnapshot(fallbackStatus); }
    // GitHub's raw-file CDN can lag an accepted heartbeat. Limit direct repository reads per client.
    if ((!Array.isArray(data.board) || Date.now()-timestamp(data.heartbeatAt)>150000) && Date.now()-lastRepositoryRead>180000) {
      lastRepositoryRead = Date.now();
      try {
        const direct = await getSnapshot(repositoryStatus, {Accept:"application/vnd.github.raw+json"});
        if (timestamp(direct.heartbeatAt) >= timestamp(data.heartbeatAt)) data = direct;
      } catch { /* Keep the readable raw or Pages snapshot if the API rate limit is reached. */ }
    }
    const incomingTime = timestamp(data.heartbeatAt);
    const currentTime = snapshot ? timestamp(snapshot.heartbeatAt) : null;
    if (!snapshot || currentTime === null || (incomingTime !== null && incomingTime >= currentTime)) {
      snapshot = data;
      render(data, true);
    }
    $("fetch-notice").hidden = true;
  } catch {
    render(snapshot || {}, !snapshot);
    $("fetch-notice").textContent = snapshot
      ? "The latest update is unavailable. Showing the last received check-in."
      : "The status feed is currently unavailable. GitHub requests are still open.";
    $("fetch-notice").hidden = false;
  } finally {
    refreshing = false;
    $("refresh").disabled = false;
  }
}

refresh();
checkReport();
setInterval(() => { if (snapshot && !document.hidden) render(snapshot, false); }, 10000);
setInterval(() => { refresh(); if (!document.hidden) checkReport(); }, 30000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { refresh(); checkReport(); } });
