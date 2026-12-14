import { action, byId, element, sideName } from "./desk.js";
import { askCoach, studyPlan } from "./mentor.js";

const profileKey = "kibitz.profile.v1";

export function attachMentor(desk, progress) {
  const panel = desk.add("coach", "Coach", { open, leave });
  panel.innerHTML = `
    <h2>Study plan</h2>
    <details id="memory">
      <summary>Player profile and memory</summary>
      <form class="tool" id="profile">
        <p>Only this browser remembers your profile. Manage individual games in Progress.</p>
        <label>Rating (optional)<input name="rating" type="number" min="0" max="4000" placeholder="1500"></label>
        <label>Goal<input name="goal" maxlength="120" placeholder="Get out of the opening safely"></label>
        <label>Coaching guidelines<textarea name="guidelines" rows="3" maxlength="300" placeholder="I play the London. Focus on undefended pieces."></textarea></label>
        <div class="actions">
          <button class="btn btn-primary">Save profile</button>
          <button type="button" class="btn" id="clear-profile">Delete profile</button>
        </div>
        <button type="button" id="manage-games" class="btn">Manage saved games</button>
      </form>
    </details>
    <p id="profile-status" role="status"></p>
    <div class="tool" id="plan"></div>
    <details id="provider">
      <summary>Ask an AI coach (optional)</summary>
      <form id="ask" class="tool" autocomplete="off">
        <p>One request sends your saved profile and up to three reviews: side, opening, scores and up to three key lines per game. No PGN headers, player names or FENs. Keep personal details out of your profile.</p>
        <label>Chat completions URL<input type="url" name="endpoint" required value="http://127.0.0.1:11434/v1/chat/completions"></label>
        <label>Model<input name="model" required maxlength="100" placeholder="Your installed model"></label>
        <label>API key (if required)<input type="password" name="key" autocomplete="off" spellcheck="false" maxlength="2048"></label>
        <label>Maximum reply tokens (64–800)<input type="number" name="maxTokens" min="64" max="800" value="384" required></label>
        <fieldset id="billing" class="tool" disabled hidden>
          <legend>Remote provider budget</legend>
          <label>Highest token price (USD per million)<input name="price" type="number" min="0" step="any" required></label>
          <label>Budget for this request (USD)<input name="budget" type="number" min="0" step="any" required></label>
          <p>Enter the higher of the input and output rates, or zero for a free model. Kibitz blocks requests estimated over budget. Set a hard limit with your provider.</p>
        </fieldset>
        <p>Prefer local Ollama or LM Studio. Use only endpoints you trust. The key is cleared on send or when you leave.</p>
        <label class="check"><input name="consent" type="checkbox" required>Send one study request to the provider above.</label>
        <div class="actions">
          <button class="btn btn-primary" id="send-plan">Ask for coaching</button>
          <button type="button" id="cancel-plan" class="btn" hidden>Cancel</button>
        </div>
      </form>
    </details>
    <p id="ai-status" role="status"></p>
    <div id="response" hidden></div>`;
  const plan = byId("plan");
  const profile = byId("profile");
  const note = byId("profile-status");
  const ask = byId("ask");
  const fields = ask.elements;
  const status = byId("ai-status");
  const response = byId("response");
  const provider = byId("provider");
  let saved = {};
  let request;

  try {
    const stored = JSON.parse(localStorage.getItem(profileKey));
    for (const key of ["rating", "goal", "guidelines"]) {
      if (typeof stored?.[key] === "string") saved[key] = stored[key];
    }
  } catch {
    note.textContent = "Can’t read a saved profile in this browser.";
  }
  for (const [name, value] of Object.entries(saved)) profile.elements[name].value = value;
  byId("manage-games").addEventListener("click", () => desk.show("progress"));
  profile.addEventListener("submit", event => {
    event.preventDefault();
    save(Object.fromEntries(new FormData(profile)));
  });
  byId("clear-profile").addEventListener("click", () => {
    profile.reset();
    save(null);
  });

  function save(data) {
    leave();
    saved = data || {};
    try {
      if (data) localStorage.setItem(profileKey, JSON.stringify(data));
      else localStorage.removeItem(profileKey);
      note.textContent = data ? "Profile saved on this device." : "Profile deleted. Progress is separate.";
    } catch {
      note.textContent = "Couldn’t update browser storage. This change applies only until you reload.";
    }
    open();
  }

  function open() {
    const entries = progress.history();
    provider.hidden = !entries.length;
    plan.replaceChildren();
    if (!entries.length) {
      plan.append(element("p", "Review a game to see turning points, what to practice next and a checklist for your next game. The study plan needs no AI connection."),
        action("Import a game", () => byId("import-pgn").click(), "btn btn-primary"));
      return;
    }
    const game = entries[0];
    let study;
    try {
      study = studyPlan(entries, saved);
    } catch (error) {
      provider.hidden = true;
      plan.append(element("p", `${error.message} Check your saved reviews in Progress.`, "notice"),
        action("Manage reviews", () => desk.show("progress")));
      return;
    }
    plan.append(element("p", `${sideName(game.color)} · ${game.opening || `${game.report.items.length} moves`} · Local plan`),
      element("h3", study.focus), element("p", study.summary));
    if (study.moments.length) {
      const moments = element("div", null, "tool-list");
      for (const { ply, text } of study.moments) {
        moments.append(action(text, () => {
          if (progress.restore(game)) desk.board.seek(ply);
        }, "line-row"));
      }
      plan.append(element("h3", "Revisit a decision"), moments);
    }
    const steps = element("ol");
    for (const step of study.steps) steps.append(element("li", step));
    plan.append(element("h3", "Before your next game"), steps);
  }

  function clearResponse() {
    response.hidden = true;
    response.textContent = "";
    status.textContent = "";
  }

  function updateBudget() {
    const billing = byId("billing");
    let local = false;
    try {
      const { hostname } = new URL(fields.endpoint.value);
      local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
    } catch {
      // A partial URL is common while typing; the form checks it on submit.
    }
    billing.hidden = billing.disabled = local;
  }

  function setBusy(value) {
    for (const control of fields) control.disabled = value;
    if (!value) updateBudget();
    byId("cancel-plan").hidden = !value;
    byId("cancel-plan").disabled = false;
  }

  function leave() {
    request?.abort();
    request = null;
    fields.key.value = "";
    fields.consent.checked = false;
    provider.open = false;
    plan.replaceChildren();
    setBusy(false);
    clearResponse();
  }

  byId("cancel-plan").addEventListener("click", () => {
    leave();
    open();
    status.textContent = "Stopped waiting for the provider. It may already have received your request.";
  });
  ask.addEventListener("input", event => {
    if (event.target !== fields.consent) fields.consent.checked = false;
    if (event.target === fields.endpoint) {
      fields.key.value = "";
      updateBudget();
    }
  });
  ask.addEventListener("submit", async event => {
    event.preventDefault();
    if (request || !fields.consent.checked || !progress.history().length) return;
    const controller = new AbortController();
    request = controller;
    const options = Object.fromEntries(new FormData(ask));
    options.maxTokens = Number(options.maxTokens);
    if (options.price != null) {
      options.price = Number(options.price);
      options.budget = Number(options.budget);
    }
    options.signal = controller.signal;
    fields.key.value = "";
    fields.consent.checked = false;
    clearResponse();
    setBusy(true);
    status.textContent = "Waiting for your provider…";
    try {
      const result = await askCoach(progress.history(), saved, options);
      if (request !== controller) return;
      status.textContent = "AI explanation. Check suggested moves against Stockfish.";
      response.textContent = result;
      response.hidden = false;
    } catch (err) {
      if (request === controller) status.textContent = err.message;
    } finally {
      if (request === controller) {
        request = null;
        setBusy(false);
      }
    }
  });
}
