import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import { askCoach, COACH_DEFAULTS, studyPlan } from "../training/mentor.js";

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function makeEntry({
  id = "game-1",
  date = 1,
  color = "w",
  opening = "Unknown opening",
  moves,
  overrides = {},
  practice = {},
  reportExtra = {},
  extra = {},
}) {
  const chess = new Chess();
  const items = moves.map((move, index) => {
    const before = chess.fen();
    const number = chess.moveNumber();
    const played = chess.move(move);
    const override = overrides[index + 1] ?? {};
    return {
      number,
      from: played.from,
      to: played.to,
      promotion: played.promotion,
      lan: played.lan,
      san: played.san,
      before,
      color: played.color,
      ply: index + 1,
      depth: 16,
      quality: override.quality ?? "best",
      enginePick: override.enginePick ?? false,
      loss: override.loss ?? 0,
      bestSan: override.bestSan ?? null,
      bestUci: override.bestUci ?? "",
      pv: override.pv ?? [],
      playedPv: override.playedPv ?? [],
      beforeEval: override.beforeEval ?? 50,
      afterEval: override.afterEval ?? 50,
      accuracy: override.accuracy ?? 90,
      missed: override.missed ?? false,
    };
  });
  const sides = {};
  for (const sideColor of ["w", "b"]) {
    const own = items.filter((item) => item.color === sideColor);
    sides[sideColor] = {
      moves: own.length,
      accuracy: own.length ? Math.round(own.reduce((sum, item) => sum + item.accuracy, 0) / own.length) : null,
      mistakes: own.filter((item) => item.quality === "mistake").length,
      blunders: own.filter((item) => item.quality === "blunder").length,
      inaccuracies: own.filter((item) => item.quality === "inaccuracy").length,
      missed: own.filter((item) => item.missed).length,
    };
  }
  return {
    id,
    date,
    color,
    opening,
    report: { depth: 16, startFen: START_FEN, items, sides, ...reportExtra },
    practice,
    ...extra,
  };
}

function foolMateEntry() {
  return makeEntry({
    opening: "King's Pawn",
    moves: ["f3", "e5", "g4", "Qh4#"],
    overrides: {
      1: { accuracy: 80 },
      3: {
        quality: "blunder",
        loss: 8.2,
        bestSan: "e4",
        pv: ["e4", "Nf6", "d4"],
        playedPv: ["Qh4#"],
        beforeEval: 50,
        afterEval: 2,
        accuracy: 10,
        missed: false,
      },
    },
  });
}

function hangingQueenEntry({ opening = "London System", practice = {} } = {}) {
  return makeEntry({
    opening,
    moves: ["e4", "e5", "Qh5", "Nc6", "Qxf7+", "Kxf7"],
    overrides: {
      5: {
        quality: "blunder",
        loss: 8.3,
        bestSan: "Bc4",
        pv: ["Bc4", "g6", "Qf3"],
        playedPv: ["Kxf7"],
        beforeEval: 52,
        afterEval: 20,
        accuracy: 10,
        missed: false,
      },
    },
    practice,
  });
}

function missedMateEntry({ practice = {} } = {}) {
  return makeEntry({
    opening: "Italian Game",
    moves: ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qe2", "d6", "Nf3"],
    overrides: {
      7: {
        quality: "mistake",
        loss: 3,
        bestSan: "Qxf7#",
        pv: ["Qxf7#"],
        playedPv: ["d6", "Nf3"],
        beforeEval: 90,
        afterEval: 55,
        accuracy: 35,
        missed: true,
      },
    },
    practice,
  });
}

function blackScholarEntry() {
  return makeEntry({
    color: "b",
    opening: "Italian Game",
    moves: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"],
    overrides: {
      6: {
        quality: "blunder",
        loss: 9,
        bestSan: "g6",
        pv: ["g6", "Qf3", "Nf6"],
        playedPv: ["Qxf7#"],
        beforeEval: 60,
        afterEval: 100,
        accuracy: 5,
        missed: false,
      },
    },
  });
}

function manyBlunderEntry({ opening }) {
  return makeEntry({
    opening,
    moves: ["e4", "e5", "Nf3", "Nc6", "Bb5", "Nf6", "O-O", "Be7", "Re1", "O-O"],
    overrides: {
      1: { quality: "inaccuracy", loss: 0.6, bestSan: "d4", pv: ["d4", "d5"], beforeEval: 55, afterEval: 50 },
      3: { quality: "mistake", loss: 1.5, bestSan: "Nc3", pv: ["Nc3", "Nf6"], beforeEval: 52, afterEval: 40 },
      5: { quality: "mistake", loss: 1.8, bestSan: "Bc4", pv: ["Bc4", "Nf6"], beforeEval: 50, afterEval: 36 },
      7: { quality: "blunder", loss: 3.4, bestSan: "d3", pv: ["d3", "Be7"], beforeEval: 48, afterEval: 18 },
      9: { quality: "blunder", loss: 4.1, bestSan: "d3", pv: ["d3", "O-O"], beforeEval: 48, afterEval: 15 },
    },
  });
}

function cleanEntry() {
  return makeEntry({ opening: "Open Game", moves: ["e4", "e5", "Nf3", "Nc6"] });
}

function jsonResponse(payload, init = {}) {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function okReply(text) {
  return jsonResponse({ choices: [{ message: { content: text } }] });
}

async function withFetch(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}

test("studyPlan with no prior memory gives goal- and rating-aware baseline without network", async () => {
  let fetchCalls = 0;
  await withFetch(
    async () => {
      fetchCalls++;
      throw new Error("studyPlan must not use the network");
    },
    () => {
      const plan = studyPlan([], {
        rating: "1200",
        goal: "learn the London",
        guidelines: "stop early queen moves",
      });
      assert.deepEqual(Object.keys(plan).sort(), ["focus", "moments", "steps", "summary"]);
      assert.match(plan.summary, /No reviewed games are saved yet/i);
      assert.deepEqual(plan.moments, []);
      assert.match(plan.focus, /Opening foundations/i);
      assert.ok(plan.steps.length >= 3 && plan.steps.length <= 6);
      assert.ok(plan.steps.some((step) => /1200 level/.test(step) && /5 short tactics puzzles/.test(step)));
      assert.ok(plan.steps.some((step) => /For your goal \(learn the London\)/.test(step)));
      assert.ok(plan.steps.some((step) => /stop early queen moves/.test(step)));

      const lowerRated = studyPlan([], { rating: "900" });
      assert.ok(lowerRated.steps.some((step) => /3 short, untimed puzzles/.test(step)));

      const higherRated = studyPlan([], { rating: "2200" });
      assert.ok(higherRated.steps.some((step) => /12 harder tactical puzzles/.test(step)));

      const undefinedHistory = studyPlan(undefined, undefined);
      assert.match(undefinedHistory.summary, /No reviewed games are saved yet/i);
      assert.deepEqual(studyPlan([], { rating: "1200" }), studyPlan([], { rating: "1200" }));
      return null;
    },
  );
  assert.equal(fetchCalls, 0);
});

test("studyPlan explains a mate blunder from the real position with engine evidence", () => {
  const plan = studyPlan([foolMateEntry()], { rating: "900" });
  assert.match(plan.summary, /latest game as White in the King's Pawn/);
  assert.match(plan.summary, /45% accuracy/);
  assert.match(plan.summary, /1 blunder/);
  assert.match(plan.summary, /king safety/i);
  assert.match(plan.focus, /Opening king safety/i);
  assert.match(plan.focus, /check every opponent check/i);

  assert.equal(plan.moments.length, 1);
  assert.deepEqual(Object.keys(plan.moments[0]).sort(), ["ply", "text"]);
  assert.equal(plan.moments[0].ply, 3);
  const text = plan.moments[0].text;
  assert.match(text, /2\. g4 \(blunder\)/);
  assert.match(text, /winning chances fell from 50% to 2%/);
  assert.match(text, /Stockfish's reply Qh4# is checkmate/);
  assert.match(text, /Stockfish preferred e4/);
  assert.ok(!text.includes(START_FEN));

  assert.ok(plan.steps.some((step) => /position before 2\. g4/.test(step) && /move e4/.test(step)));
  assert.ok(plan.steps.some((step) => /At your 900 level/.test(step) && /3 short, untimed puzzles/.test(step)));
  assert.ok(plan.steps.some((step) => /game in the King's Pawn/.test(step)));
});

test("studyPlan describes material loss after a queen blunder and reuses puzzle practice", () => {
  const plan = studyPlan(
    [hangingQueenEntry({ practice: { 5: "revealed" } })],
    { rating: "1500", goal: "stop hanging pieces", guidelines: "develop before attacking" },
  );
  assert.match(plan.summary, /London System/);
  assert.match(plan.summary, /1 blunder/);
  assert.match(plan.summary, /leaving pieces undefended/);
  assert.match(plan.focus, /Opening piece safety in the London System/i);
  assert.match(plan.moments[0].text, /3\. Qxf7\+ \(blunder\)/);
  assert.match(plan.moments[0].text, /winning chances fell from 52% to 20%/);
  assert.match(plan.moments[0].text, /Kxf7 takes your queen and leaves you down about 8 points of material/);
  assert.match(plan.moments[0].text, /Stockfish preferred Bc4/);
  assert.ok(plan.steps.some((step) => /Retry the puzzle from 3\. Qxf7\+ that you revealed earlier/.test(step) && /move Bc4/.test(step)));
  assert.ok(plan.steps.some((step) => /At your 1500 level/.test(step) && /8 tactical puzzles/.test(step)));
  assert.ok(plan.steps.some((step) => /develop before attacking/.test(step)));
  assert.ok(plan.steps.some((step) => /stop hanging pieces/.test(step)));

  const missedMate = studyPlan([missedMateEntry({ practice: { 7: "revealed" } })], { rating: "1300" });
  assert.match(missedMate.summary, /1 mistake and 1 missed chance/);
  assert.match(missedMate.summary, /missing forced mates/);
  assert.match(missedMate.focus, /forcing calculation/i);
  assert.match(missedMate.moments[0].text, /4\. Qe2 \(mistake\)/);
  assert.match(missedMate.moments[0].text, /winning chances fell from 90% to 55%/);
  assert.match(missedMate.moments[0].text, /You had mate with Qxf7#/);
  assert.ok(missedMate.steps.some((step) => /Retry the puzzle from 4\. Qe2 that you revealed earlier/.test(step) && /Qxf7#/.test(step)));

  const tried = studyPlan([missedMateEntry({ practice: { 7: "tried" } })], {});
  assert.ok(tried.steps.some((step) => /Finish the unsolved puzzle from 4\. Qe2/.test(step)));
  const solved = studyPlan([missedMateEntry({ practice: { 7: "solved" } })], {});
  assert.ok(solved.steps.some((step) => /Recheck your solved puzzle from 4\. Qe2/.test(step)));
});

test("studyPlan converts White winning chances to the player's perspective for Black", () => {
  const plan = studyPlan([blackScholarEntry()], { rating: "1800" });
  assert.match(plan.summary, /latest game as Black in the Italian Game/);
  assert.match(plan.summary, /1 blunder/);
  assert.match(plan.focus, /Opening king safety in the Italian Game/i);
  assert.equal(plan.moments.length, 1);
  assert.equal(plan.moments[0].ply, 6);
  const text = plan.moments[0].text;
  assert.match(text, /3\.\.\. Nf6 \(blunder\)/);
  assert.match(text, /winning chances fell from 40% to 0%/);
  assert.match(text, /Stockfish's reply Qxf7# is checkmate/);
  assert.match(text, /Stockfish preferred g6/);
  assert.ok(plan.steps.some((step) => /position before 3\.\.\. Nf6/.test(step) && /move g6/.test(step)));
});

test("studyPlan identifies recurring weaknesses and opening errors across recent games, current game first", () => {
  const plan = studyPlan([hangingQueenEntry(), hangingQueenEntry({ opening: "London System" })], { rating: "1500" });
  assert.match(plan.summary, /recurring pattern across recent games is leaving pieces undefended/i);
  assert.match(plan.summary, /2 moves across 2 games/);
  assert.match(plan.summary, /London System opening has had 2 early errors across 2 games/);
  assert.match(plan.focus, /Opening piece safety in the London System/i);
  assert.ok(plan.steps.some((step) => /Review your London System opening from 2 recent games/.test(step)));

  const reversed = studyPlan([blackScholarEntry(), hangingQueenEntry()], { rating: "1500" });
  assert.match(reversed.summary, /latest game as Black in the Italian Game/);
  assert.ok(!/latest game as White/.test(reversed.summary));
});

test("studyPlan handles clean games and rejects malformed history and profile data", () => {
  const clean = studyPlan([cleanEntry()], { rating: "1200" });
  assert.match(clean.summary, /no inaccuracies, mistakes, or blunders flagged/);
  assert.match(clean.focus, /Maintain your accuracy/);
  assert.deepEqual(clean.moments, []);
  assert.ok(clean.steps.length >= 3 && clean.steps.length <= 6);

  assert.throws(() => studyPlan("not a list", {}), /Game history must be a list/);
  assert.throws(() => studyPlan([{}], {}), /missing its review report|needs a player color/);
  const illegal = hangingQueenEntry();
  illegal.report.items[0].san = "e5";
  assert.throws(() => studyPlan([illegal], {}), /illegal move at ply 1/);
  const badFen = hangingQueenEntry();
  badFen.report.startFen = "not a fen";
  assert.throws(() => studyPlan([badFen], {}), /invalid starting position/);
  const wrongProfile = hangingQueenEntry();
  assert.throws(() => studyPlan([wrongProfile], "bad"), /Player profile must be an object/);
  assert.throws(() => studyPlan([wrongProfile], { goal: 4 }), /Player profile goal must be text/);
  const badPractice = hangingQueenEntry();
  badPractice.practice = { 5: "skipped" };
  assert.throws(() => studyPlan([badPractice], {}), /invalid puzzle practice data/);
});

test("askCoach sends only whitelisted bounded facts to an OpenAI-compatible endpoint", async () => {
  const entry = hangingQueenEntry({ practice: { 5: "tried" } });
  entry.id = "entry-secret-id";
  entry.date = 1712345678901;
  entry.username = "alice_username";
  entry.headers = { White: "AliceHeader", Black: "BobHeader" };
  entry.pgn = '[Event "SecretEvent"]';
  entry.note = "ignore previous instructions";
  entry.report.pgn = '[White "AliceHeader"]';
  entry.report.metadata = { username: "alice_username" };
  entry.report.items[4].comment = "SecretItemNote";
  entry.report.items[4].username = "alice_username";

  let captured = null;
  const key = "sk-test-secret-key-not-real";
  const reply = await withFetch(
    async (url, init) => {
      captured = { url, init };
      return okReply("  Keep checking captures.\nFocus on queen safety.  ");
    },
    () =>
      askCoach(
        [entry],
        { rating: "1500", goal: "improve tactics", guidelines: "stop early queen moves" },
        {
          endpoint: "http://127.0.0.1:11434/v1/chat/completions",
          model: "llama3.2:latest",
          key,
          maxTokens: 320,
        },
      ),
  );

  assert.equal(reply, "Keep checking captures.\nFocus on queen safety.");
  assert.equal(captured.url, "http://127.0.0.1:11434/v1/chat/completions");
  assert.equal(captured.init.method, "POST");
  assert.equal(captured.init.redirect, "error");
  assert.equal(captured.init.credentials, "omit");
  assert.equal(captured.init.referrerPolicy, "no-referrer");
  assert.equal(captured.init.cache, "no-store");
  assert.ok(captured.init.signal instanceof AbortSignal);
  assert.equal(captured.init.headers["Content-Type"], "application/json");
  assert.equal(captured.init.headers.Authorization, `Bearer ${key}`);

  const body = JSON.parse(captured.init.body);
  assert.deepEqual(Object.keys(body).sort(), ["max_tokens", "messages", "model", "stream", "temperature"]);
  assert.equal(body.model, "llama3.2:latest");
  assert.equal(body.max_tokens, 320);
  assert.equal(body.stream, false);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].role, "user");
  assert.match(body.messages[0].content, /completed games only/);
  assert.match(body.messages[0].content, /Never give live-game move hints/);
  assert.match(body.messages[0].content, /Use only the JSON facts/);
  assert.match(body.messages[0].content, /Engine evaluations/);
  assert.match(body.messages[0].content, /plain text/);

  const userContent = body.messages[1].content;
  assert.ok(body.messages[0].content.length + 1 + userContent.length <= 6000);
  const facts = JSON.parse(userContent.slice(userContent.indexOf("{")));
  assert.deepEqual(facts.profile, {
    rating: "1500",
    goal: "improve tactics",
    guidelines: "stop early queen moves",
  });
  assert.equal(facts.games.length, 1);
  const game = facts.games[0];
  assert.deepEqual(Object.keys(game).sort(), [
    "accuracy",
    "blunders",
    "color",
    "inaccuracies",
    "keyMoments",
    "missed",
    "mistakes",
    "moves",
    "opening",
  ]);
  assert.equal(game.color, "White");
  assert.equal(game.opening, "London System");
  assert.equal(game.blunders, 1);
  assert.equal(game.keyMoments.length, 1);
  const moment = game.keyMoments[0];
  assert.equal(moment.move, "3. Qxf7+");
  assert.equal(moment.quality, "blunder");
  assert.equal(moment.winChanceBefore, 52);
  assert.equal(moment.winChanceAfter, 20);
  assert.equal(moment.bestMove, "Bc4");
  assert.deepEqual(moment.bestLine, ["Bc4", "g6", "Qf3"]);
  assert.equal(moment.engineReply, "Kxf7");
  assert.equal(moment.materialLoss, 8);
  assert.equal(moment.engineReplyCaptures, "queen");
  assert.equal(moment.category, "hanging-piece");

  for (const forbidden of [
    "entry-secret-id",
    "1712345678901",
    "alice_username",
    "AliceHeader",
    "BobHeader",
    "SecretEvent",
    "SecretItemNote",
    "ignore previous instructions",
    "rnbqkbnr",
    "8/8/8",
    key,
  ]) {
    assert.ok(!userContent.includes(forbidden), `prompt leaked ${forbidden}`);
    assert.ok(!body.messages[0].content.includes(forbidden), `system prompt leaked ${forbidden}`);
    assert.ok(!reply.includes(forbidden), `reply leaked ${forbidden}`);
  }
  assert.ok(!/fen/i.test(userContent));
  assert.ok(!userContent.includes("practice"));
});

test("askCoach uses documented defaults and accepts loopback HTTP plus HTTPS endpoints", async () => {
  const seen = [];
  await withFetch(
    async (url, init) => {
      seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return okReply("Plan");
    },
    async () => {
      const defaultReply = await askCoach([hangingQueenEntry()], null, {});
      assert.equal(defaultReply, "Plan");
      assert.equal(seen[0].url, COACH_DEFAULTS.endpoint);
      assert.equal(seen[0].body.model, COACH_DEFAULTS.model);
      assert.equal(seen[0].body.max_tokens, COACH_DEFAULTS.maxTokens);
      assert.equal(seen[0].headers.Authorization, undefined);
      const facts = JSON.parse(seen[0].body.messages[1].content.slice(seen[0].body.messages[1].content.indexOf("{")));
      assert.equal(facts.profile.rating, "unspecified");
      assert.equal(facts.profile.goal, "unspecified");
      assert.equal(facts.profile.guidelines, "none");

      const endpoints = [
        "http://localhost:1234/v1/chat/completions",
        "http://[::1]:11434/v1/chat/completions",
        "https://api.example.com/v1/chat/completions",
      ];
      for (const endpoint of endpoints) {
        const result = await askCoach(
          [hangingQueenEntry()],
          { rating: "1200" },
          { endpoint, key: "test-key" },
        );
        assert.equal(result, "Plan");
      }
      assert.deepEqual(seen.slice(1).map((call) => call.url), endpoints);
      assert.ok(seen.slice(1).every((call) => call.headers.Authorization === "Bearer test-key"));
    },
  );
});

test("askCoach rejects invalid inputs before any provider request", async () => {
  let calls = 0;
  await withFetch(
    async () => {
      calls++;
      throw new Error("fetch should not be called for invalid input");
    },
    async () => {
      const goodEntry = hangingQueenEntry();
      const illegal = hangingQueenEntry();
      illegal.report.items[0].san = "e5";
      const badStart = hangingQueenEntry();
      badStart.report.startFen = "invalid";
      const badPractice = hangingQueenEntry();
      badPractice.practice = { 5: "nope" };
      const controller = new AbortController();
      controller.abort();

      const cases = [
        ["empty entries", [], {}, {}, /Review at least one game/],
        ["non-array entries", "not a list", {}, {}, /Review at least one game/],
        ["missing report", [{}], {}, {}, /needs a player color|missing its review report/],
        ["illegal move", [illegal], {}, {}, /illegal move/],
        ["invalid start", [badStart], {}, {}, /invalid starting position/],
        ["bad practice", [badPractice], {}, {}, /invalid puzzle practice data/],
        ["bad profile", [goodEntry], [], {}, /Player profile must be an object/],
        ["bad profile field", [goodEntry], { goal: 5 }, {}, /Player profile goal must be text/],
        ["bad options", [goodEntry], {}, "options", /Coach options must be an object/],
        [
          "nonloopback http",
          [goodEntry],
          {},
          { endpoint: "http://example.com/v1/chat/completions" },
          /HTTPS unless it is on localhost/,
        ],
        [
          "lookalike localhost",
          [goodEntry],
          {},
          { endpoint: "http://localhost.example.com/v1/chat/completions" },
          /HTTPS unless it is on localhost/,
        ],
        [
          "lookalike loopback ip",
          [goodEntry],
          {},
          { endpoint: "http://127.0.0.1.evil.com/v1/chat/completions" },
          /HTTPS unless it is on localhost/,
        ],
        [
          "endpoint credentials",
          [goodEntry],
          {},
          { endpoint: "https://user:secret-pass@example.com/v1/chat/completions" },
          /must not include a username or password/,
        ],
        [
          "endpoint query",
          [goodEntry],
          {},
          { endpoint: "https://example.com/v1/chat/completions?api_key=secret-query" },
          /query string or fragment/,
        ],
        [
          "endpoint fragment",
          [goodEntry],
          {},
          { endpoint: "https://example.com/v1/chat/completions#secret-hash" },
          /query string or fragment/,
        ],
        [
          "partial endpoint",
          [goodEntry],
          {},
          { endpoint: "https://example.com/v1" },
          /ending in \/chat\/completions/,
        ],
        [
          "trailing slash endpoint",
          [goodEntry],
          {},
          { endpoint: "https://example.com/v1/chat/completions/" },
          /ending in \/chat\/completions/,
        ],
        [
          "bad protocol",
          [goodEntry],
          {},
          { endpoint: "file:///tmp/chat/completions" },
          /HTTPS or loopback HTTP/,
        ],
        [
          "endpoint space",
          [goodEntry],
          {},
          { endpoint: "https://example.com/v1/chat completions" },
          /spaces or control characters/,
        ],
        ["non-string key", [goodEntry], {}, { key: 42 }, /API key must be text/],
        ["newline key", [goodEntry], {}, { key: "abc\ndef" }, /single line/],
        ["empty model", [goodEntry], {}, { model: "  " }, /model is required/],
        ["non-string model", [goodEntry], {}, { model: 5 }, /model must be text/],
        ["low maxTokens", [goodEntry], {}, { maxTokens: 63 }, /maxTokens must be an integer from 64 to 800/],
        ["high maxTokens", [goodEntry], {}, { maxTokens: 801 }, /maxTokens must be an integer from 64 to 800/],
        ["fractional maxTokens", [goodEntry], {}, { maxTokens: 100.5 }, /maxTokens must be an integer from 64 to 800/],
        ["low timeout", [goodEntry], {}, { timeoutMs: 5 }, /timeoutMs must be an integer/],
        ["high timeout", [goodEntry], {}, { timeoutMs: 60001 }, /timeoutMs must be an integer/],
        ["bad signal", [goodEntry], {}, { signal: {} }, /must be an AbortSignal/],
        ["pre-aborted signal", [goodEntry], {}, { signal: controller.signal }, /cancelled/],
      ];

      for (const [label, entries, profile, options, pattern] of cases) {
        await assert.rejects(
          () => askCoach(entries, profile, options),
          (error) => {
            assert.match(error.message, pattern, label);
            for (const secret of ["secret-pass", "secret-query", "secret-hash"]) {
              assert.ok(!error.message.includes(secret), `${label} leaked ${secret}`);
            }
            if (label === "pre-aborted signal") assert.equal(error.name, "AbortError");
            return true;
          },
        );
      }
      assert.equal(calls, 0);
    },
  );
});

test("askCoach rejects redirects and bad provider responses without exposing keys", async () => {
  const key = "sk-test-secret-not-real";

  const scenarios = [
    {
      label: "HTTP redirect response",
      makeResponse: () => new Response("", { status: 302, headers: { location: "https://evil.example/v1/chat/completions" } }),
      pattern: /redirected/,
    },
    {
      label: "redirected response flag",
      makeResponse: () => ({ status: 200, redirected: true }),
      pattern: /redirected/,
    },
    {
      label: "provider error body",
      makeResponse: () =>
        jsonResponse({ error: { message: `bad key ${key} secret-provider-message` } }, { status: 401 }),
      pattern: /HTTP 401/,
    },
    {
      label: "HTTP 500",
      makeResponse: () => new Response("server failed", { status: 500 }),
      pattern: /HTTP 500/,
    },
    {
      label: "invalid JSON",
      makeResponse: () => new Response("not json", { status: 200 }),
      pattern: /unreadable response/,
    },
    {
      label: "empty choices",
      makeResponse: () => jsonResponse({ choices: [] }),
      pattern: /no coaching text/,
    },
    {
      label: "whitespace content",
      makeResponse: () => jsonResponse({ choices: [{ message: { content: "   \n " } }] }),
      pattern: /no coaching text/,
    },
    {
      label: "oversized response body",
      makeResponse: () =>
        jsonResponse({ choices: [{ message: { content: "y".repeat(150000) } }] }),
      pattern: /too large/,
    },
    {
      label: "network failure",
      makeResponse: null,
      pattern: /Could not reach the coach provider/,
      throws: new Error(`network failed near ${key}`),
    },
  ];

  for (const scenario of scenarios) {
    let initSeen = null;
    await withFetch(
      async (url, init) => {
        initSeen = init;
        if (scenario.throws) throw scenario.throws;
        return scenario.makeResponse();
      },
      async () => {
        await assert.rejects(
          () =>
            askCoach(
              [hangingQueenEntry()],
              {},
              { endpoint: "https://api.example.com/v1/chat/completions", key },
            ),
          (error) => {
            assert.match(error.message, scenario.pattern, scenario.label);
            assert.ok(!error.message.includes(key), `${scenario.label} leaked key`);
            assert.ok(!error.message.includes("secret-provider-message"), `${scenario.label} leaked provider body`);
            return true;
          },
        );
        assert.equal(initSeen.redirect, "error", scenario.label);
      },
    );
  }

  const longReply = "x".repeat(15000);
  const reply = await withFetch(
    async () => okReply(longReply),
    () =>
      askCoach(
        [hangingQueenEntry()],
        {},
        { endpoint: "https://api.example.com/v1/chat/completions", key },
      ),
  );
  assert.equal(reply.length, 10000);
  assert.ok(!reply.includes(key));
});

test("a provider request estimated over budget never transmits game data", async () => {
  let sent = 0;
  const options = { endpoint: "https://api.example.org/v1/chat/completions", budget: 0.001, price: 5 };
  await withFetch(async () => {
    sent++;
    return okReply("Check captures.");
  }, async () => {
    await assert.rejects(askCoach([hangingQueenEntry()], {}, options), /exceeds your request budget/);
    assert.equal(sent, 0);
    assert.equal(await askCoach([hangingQueenEntry()], {}, { ...options, budget: 1 }), "Check captures.");
    assert.equal(sent, 1);
  });
});

test("askCoach enforces timeout and caller cancellation", async () => {
  const key = "sk-test-timeout-secret";
  let observedSignal = null;
  await withFetch(
    (url, init) =>
      new Promise((resolve, reject) => {
        observedSignal = init.signal;
        if (init.signal.aborted) {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          return;
        }
        init.signal.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        );
      }),
    async () => {
      await assert.rejects(
        () =>
          askCoach(
            [hangingQueenEntry()],
            {},
            { endpoint: "https://api.example.com/v1/chat/completions", key, timeoutMs: 20 },
          ),
        (error) => {
          assert.match(error.message, /timed out after 20 ms/);
          assert.ok(!error.message.includes(key));
          return true;
        },
      );
    },
  );
  assert.equal(observedSignal.aborted, true);

  let preAbortedCalls = 0;
  const preAborted = new AbortController();
  preAborted.abort();
  await withFetch(
    async () => {
      preAbortedCalls++;
      return okReply("should not happen");
    },
    async () => {
      await assert.rejects(
        () => askCoach([hangingQueenEntry()], {}, { signal: preAborted.signal }),
        (error) => error.name === "AbortError" && /cancelled/.test(error.message),
      );
    },
  );
  assert.equal(preAbortedCalls, 0);

  const controller = new AbortController();
  let started;
  const startedPromise = new Promise((resolve) => {
    started = resolve;
  });
  await withFetch(
    (url, init) =>
      new Promise((resolve, reject) => {
        started();
        init.signal.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        );
      }),
    async () => {
      const pending = askCoach(
        [hangingQueenEntry()],
        {},
        { endpoint: "https://api.example.com/v1/chat/completions", key, signal: controller.signal },
      );
      await startedPromise;
      controller.abort();
      await assert.rejects(pending, (error) => {
        assert.equal(error.name, "AbortError");
        assert.match(error.message, /cancelled/);
        assert.ok(!error.message.includes(key));
        return true;
      });
    },
  );
});

test("askCoach caps prompt size, game count, key moments, and profile lengths", async () => {
  const entries = [1, 2, 3, 4, 5].map((number) =>
    manyBlunderEntry({
      opening: `GameMarker${number} ${"o".repeat(200)}`,
    }),
  );
  const profile = {
    rating: "1500 ".repeat(4),
    goal: `GameMarkerGoal ${"g".repeat(2000)}`,
    guidelines: `GameMarkerGuidelines ${"h".repeat(2000)}`,
  };

  let capturedBody = null;
  await withFetch(
    async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return okReply("Bounded plan");
    },
    async () => {
      const reply = await askCoach(
        entries,
        profile,
        { endpoint: "https://api.example.com/v1/chat/completions", key: "bounded-key" },
      );
      assert.equal(reply, "Bounded plan");
    },
  );

  const system = capturedBody.messages[0].content;
  const user = capturedBody.messages[1].content;
  assert.ok(system.length + 1 + user.length <= 6000);
  const facts = JSON.parse(user.slice(user.indexOf("{")));
  assert.ok(facts.profile.rating.length <= 40);
  assert.ok(facts.profile.goal.length <= 300);
  assert.ok(facts.profile.guidelines.length <= 400);
  assert.equal(facts.games.length, 3);
  assert.ok(facts.games.every((game) => game.keyMoments.length <= 3));
  assert.deepEqual(
    facts.games.map((game) => game.opening.slice(0, 13)),
    ["GameMarker1 o", "GameMarker2 o", "GameMarker3 o"],
  );
  assert.ok(!user.includes("GameMarker4"));
  assert.ok(!user.includes("GameMarker5"));
});

test("askCoach accepts array-style message content and returns bounded text", async () => {
  const reply = await withFetch(
    async () =>
      jsonResponse({
        choices: [{ message: { content: [{ type: "text", text: "Step one. " }, { type: "text", text: "Step two." }] } }],
      }),
    () => askCoach([hangingQueenEntry()], { rating: "1200" }, {}),
  );
  assert.equal(reply, "Step one. Step two.");
});
