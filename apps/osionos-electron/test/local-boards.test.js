"use strict";
// The whiteboard served from the workspace folder (ruling embedded-brain-board EB13–EB24):
// hydrawn's v1 board routes, answered by the files edition with no service behind them.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { boardsRig, sceneOf, PNG, BOARDS, load } = require("./support/boards-rig");
const { BOARD_PICTURE } = require("../desktop-app-protocol");

const SLUG = "abcd2345efgh";

describe("whiteboard token", () => {
  it("is minted for the signed-in owner only, random, and good for five minutes", async () => {
    const { send, mint, clock } = await boardsRig();
    assert.equal((await send("POST", "/api/whiteboard/token", { body: {} })).status, 401);
    const [a, b] = [await mint(), await mint()];
    assert.equal(a.status, 200);
    assert.equal(a.json.ok, true);
    assert.equal(a.json.exp, Math.floor(clock.ms / 1000) + 300);
    assert.notEqual(a.json.token, b.json.token);
    assert.ok(Buffer.from(a.json.token.split(".").pop(), "base64url").length >= 16, "at least 128 random bits");
  });

  it("opens the board routes and nothing else; the app session opens no board (EB18)", async () => {
    const { send, board, jwt, bearer } = await boardsRig();
    assert.equal((await board("GET")).status, 200);
    assert.equal((await send("GET", BOARDS, { bearer: jwt })).code, "unauthorized");
    assert.equal((await send("GET", BOARDS)).status, 401);
    assert.equal((await send("GET", "/api/workspaces", { bearer })).status, 401);
    assert.equal((await send("POST", "/api/whiteboard/token", { body: {}, bearer })).status, 401);
  });

  it("dies after five minutes and at sign-out", async () => {
    const first = await boardsRig();
    first.clock.ms += 300_000;
    assert.equal((await first.board("GET")).status, 401);
    const second = await boardsRig();
    assert.equal((await second.send("POST", "/api/auth/bridge/logout", { bearer: second.jwt })).status, 204);
    assert.equal((await second.board("GET")).status, 401);
  });

  it("is refused past the burst, with the wait", async () => {
    const { mint } = await boardsRig();
    for (let i = 0; i < 29; i++) assert.equal((await mint()).status, 200);
    const refused = await mint();
    assert.equal(refused.status, 429);
    assert.equal(refused.json.ok, false);
  });
});

describe("a board in the workspace folder", () => {
  it("is created in the workspace the call names, as a file no page owns (EB13)", async () => {
    const { board, create, dirOf, home, send, jwt, workspace } = await boardsRig();
    assert.equal((await board("POST", "", { body: { title: "Plan" } })).code, "workspace_required");
    const made = await create();
    assert.equal(made.status, 201);
    assert.match(made.json.slug, /^[a-z0-9]{12}$/);
    assert.deepEqual({ title: made.json.title, rev: made.json.rev, elementCount: made.json.elementCount, thumbnailAt: made.json.thumbnailAt }, { title: "Plan", rev: 0, elementCount: 0, thumbnailAt: null });
    assert.deepEqual(fs.readdirSync(dirOf()), [`${made.json.slug}.board.json`]);
    assert.deepEqual(fs.readdirSync(path.join(home, "userData")), ["workspaces.json"]);
    assert.deepEqual((await send("GET", `/api/pages/all?workspaceId=${workspace._id}`, { bearer: jwt })).json, []);
  });

  it("is created once under a slug the page minted", async () => {
    const { create, board } = await boardsRig();
    assert.equal((await create(SLUG)).status, 201);
    const again = await create(SLUG, "Other");
    assert.deepEqual([again.status, again.json.title], [200, "Plan"]);
    assert.equal((await create("NOPE")).code, "bad_slug");
    assert.equal((await board("POST", "?workspaceId=nope", { body: { title: "x" } })).code, "workspace_not_found");
  });

  it("answers its scene with its rev as ETag, and saves only against that rev (EB22)", async () => {
    const { create, board, save, inWs } = await boardsRig();
    await create(SLUG);
    const read = await board("GET", inWs(`/${SLUG}`));
    assert.deepEqual([read.status, read.headers.get("etag"), read.json.scene.elements], [200, "\"0\"", []]);
    assert.equal((await board("PUT", inWs(`/${SLUG}`), { body: sceneOf(2) })).status, 428);
    assert.equal((await board("PUT", inWs(`/${SLUG}`), { body: sceneOf(2), headers: { "if-match": "soon" } })).code, "bad_if_match");
    assert.equal((await save(SLUG, sceneOf(2), 7)).code, "conflict");
    const saved = await save(SLUG, sceneOf(2, { title: "Renamed" }), 0);
    assert.deepEqual([saved.status, saved.headers.get("etag"), saved.json.rev, saved.json.title, saved.json.elementCount], [200, "\"1\"", 1, "Renamed", 2]);
    assert.deepEqual(saved.json.bounds, { minX: 0, minY: 0, maxX: 2, maxY: 1 });
    assert.equal((await board("GET", inWs(`/${SLUG}`))).json.scene.elements.length, 2);
  });

  it("lets one of two saves made against the same rev through", async () => {
    const { create, save } = await boardsRig();
    await create(SLUG);
    const answers = await Promise.all([save(SLUG, sceneOf(1), 0), save(SLUG, sceneOf(2), 0)]);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
  });

  it("keeps the erased elements for a merge and hides them from a plain read", async () => {
    const { create, save, board, inWs } = await boardsRig();
    await create(SLUG);
    const scene = sceneOf(2);
    scene.elements[1].isDeleted = true;
    assert.equal((await save(SLUG, scene, 0)).json.elementCount, 1);
    assert.equal((await board("GET", inWs(`/${SLUG}`))).json.scene.elements.length, 1);
    assert.equal((await board("GET", inWs(`/${SLUG}?include=tombstones`))).json.scene.elements.length, 2);
  });

  it("refuses a save that would drop most of the board unless it is forced (EB23)", async () => {
    const { create, save } = await boardsRig();
    await create(SLUG);
    assert.equal((await save(SLUG, sceneOf(20), 0)).status, 200);
    assert.deepEqual([(await save(SLUG, sceneOf(3), 1)).status, (await save(SLUG, sceneOf(3), 1)).code], [422, "shrink_refused"]);
    assert.equal((await save(SLUG, sceneOf(3), 1, undefined, "?force=1")).status, 200);
  });

  it("holds the bridge's limits: 2 MiB a scene, 20 000 elements (EB19)", async () => {
    const { create, save, board, inWs } = await boardsRig();
    await create(SLUG);
    const heavy = sceneOf(1);
    heavy.elements[0].text = "x".repeat(2 * 1024 * 1024);
    assert.deepEqual([(await save(SLUG, heavy, 0)).status, (await save(SLUG, heavy, 0)).code], [413, "payload_too_large"]);
    assert.equal((await save(SLUG, sceneOf(20_001), 0)).status, 400);
    assert.equal((await save(SLUG, { type: "osidraw", version: 1, elements: [{ id: "a" }] }, 0)).status, 400);
    assert.equal((await board("GET", inWs(`/${SLUG}`))).json.rev, 0);
  });

  it("is deleted softly: gone from the app, its file kept, its slug not reused (EB24)", async () => {
    const { create, board, inWs, dirOf } = await boardsRig();
    await create(SLUG);
    assert.equal((await board("DELETE", inWs(`/${SLUG}`))).status, 204);
    assert.equal((await board("GET", inWs(`/${SLUG}`))).status, 404);
    assert.deepEqual((await board("GET", inWs(""))).json, { boards: [], nextCursor: null });
    assert.match(JSON.parse(fs.readFileSync(path.join(dirOf(), `${SLUG}.board.json`), "utf8")).deletedAt, /^2026-12-16T12:00/);
    assert.equal((await create(SLUG)).code, "board_deleted");
  });

  it("lists newest first, a page at a time, across workspaces when none is named", async () => {
    const { create, board, inWs, registry, clock, workspace } = await boardsRig();
    const other = registry.create({ name: "Second" });
    await create("aaaaaaaa1111");
    clock.ms += 1000;
    await create("bbbbbbbb2222");
    clock.ms += 1000;
    await create("cccccccc3333", "Elsewhere", other);
    const page = await board("GET", inWs("?limit=1"));
    assert.deepEqual([page.json.boards.map((b) => b.slug), page.json.nextCursor], [["bbbbbbbb2222"], "1"]);
    assert.deepEqual((await board("GET", inWs("?limit=1&cursor=1"))).json.boards.map((b) => b.slug), ["aaaaaaaa1111"]);
    const all = await board("GET");
    assert.deepEqual(all.json.boards.map((b) => [b.slug, b.workspaceId]), [["cccccccc3333", other._id], ["bbbbbbbb2222", workspace._id], ["aaaaaaaa1111", workspace._id]]);
  });

  it("stops at 200 boards a workspace", async () => {
    const { create, dirOf } = await boardsRig();
    fs.mkdirSync(dirOf(), { recursive: true });
    const file = JSON.stringify({ type: "asap-board", version: 1, title: "Synced", rev: 0, scene: sceneOf(0) });
    for (let i = 0; i < 200; i++) fs.writeFileSync(path.join(dirOf(), `synced${String(i).padStart(6, "0")}.board.json`), file);
    assert.deepEqual([(await create()).status, (await create()).code], [403, "board_limit"]);
  });
});

describe("a board's workspace", () => {
  it("is the one the call names; unnamed, a slug held twice is refused, never guessed (EB17)", async () => {
    const { create, save, board, inWs, registry, workspace } = await boardsRig();
    const other = registry.create({ name: "Second" });
    await create(SLUG);
    assert.equal((await board("GET", `/${SLUG}`)).status, 200);
    await create(SLUG, "Copy", other);
    await save(SLUG, sceneOf(3), 0, other);
    assert.equal((await board("GET", `/${SLUG}`)).code, "ambiguous_board");
    assert.equal((await board("PUT", `/${SLUG}`, { body: sceneOf(1), headers: { "if-match": "\"0\"" } })).code, "ambiguous_board");
    assert.equal((await board("GET", inWs(`/${SLUG}`, workspace))).json.elementCount, 0);
    assert.equal((await board("GET", inWs(`/${SLUG}`, other))).json.elementCount, 3);
    assert.equal((await board("GET", "/zzzzzzzz9999")).status, 404);
  });

  it("is never a folder opened from this computer (EB16)", async () => {
    const { board, inWs, registry, home } = await boardsRig();
    const outside = path.join(home, "outside");
    fs.mkdirSync(outside);
    const attached = await registry.attach({ dir: outside, name: "Outside", rootId: "r1" });
    assert.deepEqual([(await board("POST", inWs("", attached), { body: { title: "x" } })).status, (await board("GET", inWs("", attached))).code], [403, "boards_not_here"]);
    assert.deepEqual(fs.readdirSync(outside), []);
  });
});

describe("a board's picture", () => {
  it("is a PNG of at most 512 KiB, kept beside the board", async () => {
    const { create, board, inWs, dirOf } = await boardsRig();
    await create(SLUG);
    const put = (body, type = "image/png") => board("PUT", inWs(`/${SLUG}/thumbnail`), { body, headers: { "content-type": type } });
    assert.equal((await board("GET", inWs(`/${SLUG}/thumbnail`))).status, 404);
    assert.equal((await put(Buffer.from("<svg onload=alert(1)>"))).status, 415);
    assert.equal((await put(PNG, "image/jpeg")).status, 415);
    assert.equal((await put(Buffer.concat([PNG, Buffer.alloc(512 * 1024)]))).status, 413);
    assert.equal(fs.existsSync(path.join(dirOf(), `${SLUG}.png`)), false, "a refused picture left a file");
    assert.equal((await put(PNG)).status, 204);
    const got = await board("GET", inWs(`/${SLUG}/thumbnail`));
    assert.deepEqual([got.status, got.headers.get("content-type"), got.bytes.equals(PNG)], [200, "image/png", true]);
    assert.ok(fs.existsSync(path.join(dirOf(), `${SLUG}.png`)));
    assert.notEqual((await board("GET", inWs(""))).json.boards[0].thumbnailAt, null);
    assert.equal((await board("PUT", inWs("/zzzzzzzz9999/thumbnail"), { body: PNG, headers: { "content-type": "image/png" } })).status, 404);
  });

  // Ruling embedded-brain-board PG6: what the write gate now lets reach this route.
  it("needs the board token, and stops at 512 KiB even when no length is announced", async () => {
    const { create, board, inWs, dirOf, send, api, bearer, jwt } = await boardsRig();
    await create(SLUG);
    const route = inWs(`/${SLUG}/thumbnail`);
    const png = { "content-type": "image/png" };
    const full = Buffer.concat([PNG, Buffer.alloc(512 * 1024 - PNG.length)]);
    for (const token of [undefined, jwt, "asap_wb.nope"]) {
      assert.equal((await send("PUT", `${BOARDS}${route}`, { body: PNG, headers: png, bearer: token })).status, 401);
    }
    assert.equal((await board("PUT", route, { body: Buffer.concat([full, Buffer.alloc(1)]), headers: png })).status, 413);
    const chunk = Buffer.alloc(64 * 1024, 1);
    let offered = 0;
    const unannounced = new ReadableStream({
      pull(controller) {
        offered += chunk.length;
        if (offered > 8 * 1024 * 1024) controller.close(); else controller.enqueue(chunk);
      },
    });
    const streamed = await api(new Request(`app://osionos${BOARDS}${route}`, { method: "PUT", body: unannounced, duplex: "half", headers: { ...png, authorization: `Bearer ${bearer}` } }));
    assert.equal(streamed.status, 413);
    assert.ok(offered <= 1024 * 1024, `${offered} bytes of an 8 MiB stream were asked for`);
    assert.equal(fs.existsSync(path.join(dirOf(), `${SLUG}.png`)), false);
    assert.equal((await board("PUT", route, { body: full, headers: png })).status, 204);
  });

  // PG3: the gate in desktop-app-protocol.js keeps its own copy of the slug rule.
  it("passes the write gate for exactly the slugs the board contract takes", async () => {
    const { contract } = await boardsRig();
    const { mintSlug } = await load("localBoards.mjs");
    const through = (slug) => BOARD_PICTURE.test(`/api/whiteboard/v1/boards/${slug}/thumbnail`);
    for (let made = 0; made < 1000; made++) {
      const slug = mintSlug();
      assert.ok(contract.SLUG.test(slug) && through(slug), slug);
    }
    for (const slug of ["b947fq82q3s6", "a".repeat(8), "z9".repeat(16), "a".repeat(7), "a".repeat(33), "ABCDEFGH", "abcd-efgh", "abcd_efgh", "abcdefg%68", "", "abcdefgh/x", "abcdefgh\n"]) {
      assert.equal(through(slug), contract.SLUG.test(slug), JSON.stringify(slug));
    }
  });
});
