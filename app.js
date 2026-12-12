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

function renderClock(key, value, now) {
  const time = timestamp(value);
  $(key).textContent = shortAge(time, now);
  $(key + "-time").textContent = time === null ? "No check-in recorded" : displayDate.format(time);
}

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

function render(data, tasksChanged) {
  const now = Date.now();
  const [state,title,phase] = signal(data, now);
  document.body.className = state;
  if ($("signal-title").textContent !== title) $("signal-title").textContent = title;
  $("phase").textContent = phase;
  renderClock("heartbeat", data.heartbeatAt, now);
  renderClock("activity", data.lastActivityAt, now);
  if (!tasksChanged) return;
  const count = data.counts || {};
  const measured = key => Number.isInteger(count[key]) && count[key] >= 0;
  $("queue").textContent = measured("queued") ? count.queued + " queued" : "Awaiting counts";
  $("totals").textContent = ["active","completed"].filter(measured).map(key => count[key] + " " + key).join(" · ") || "—";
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
  renderTasks("current", data.current);
  renderTasks("completed", data.completed);
}

async function getSnapshot(url, headers = {}) {
  const requestUrl = new URL(url);
  requestUrl.searchParams.set("v", String(Math.floor(Date.now()/45000)));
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
  try {
    let data;
    try { data = await getSnapshot(rawStatus); } catch { data = await getSnapshot(fallbackStatus); }
    // GitHub's raw-file CDN can lag an accepted heartbeat. Limit direct repository reads per client.
    if ((!Array.isArray(data.upNext) || Date.now()-timestamp(data.heartbeatAt)>150000) && Date.now()-lastRepositoryRead>180000) {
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
  }
}

refresh();
checkReport();
setInterval(() => { if (snapshot && !document.hidden) render(snapshot, false); }, 10000);
setInterval(() => { refresh(); if (!document.hidden) checkReport(); }, 45000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) { refresh(); checkReport(); } });
