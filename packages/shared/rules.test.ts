import { describe, expect, test } from "bun:test";
import {
  chooseBotMove,
  gameReducer,
  getLegalTiles,
  initialState,
  lobbyNeedsSync,
  type DominoTile,
  type GameState,
} from "./index";
import { hostReducer, join } from "./test-helpers";

const tile = (left: number, right: number): DominoTile => ({
  id: `${Math.min(left, right)}-${Math.max(left, right)}`,
  left,
  right,
});

/** A game in progress with chosen hands: p1, b1, p2, b2 in seats 0–3. */
function midGame(
  hands: Record<string, DominoTile[]>,
  overrides: Partial<GameState> = {},
): GameState {
  return {
    ...initialState,
    status: "playing",
    phase: "playing",
    players: {
      p1: { id: "p1", name: "Ana", isHost: false, connected: true },
      p2: { id: "p2", name: "Beto", isHost: false, connected: true },
    },
    bots: {
      b1: { id: "b1", name: "Ramon", team: "b", seat: 1 },
      b2: { id: "b2", name: "Yolanda", team: "b", seat: 3 },
    },
    teams: { a: ["p1", "p2"], b: ["b1", "b2"] },
    seats: { p1: 0, b1: 1, p2: 2, b2: 3 },
    turnOrder: ["p1", "b1", "p2", "b2"],
    hands,
    roundNumber: 2,
    ...overrides,
  };
}

describe("lobby seating", () => {
  test("a player who joins is put on a team without choosing one", () => {
    const state = join(initialState, "p1");
    expect(state.teams.a).toEqual(["p1"]);
    expect(lobbyNeedsSync(state)).toBe(false);
  });

  test("players alternate teams as they join", () => {
    let state = initialState;
    for (const id of ["p1", "p2", "p3", "p4"]) state = join(state, id);
    expect(state.teams).toEqual({ a: ["p1", "p3"], b: ["p2", "p4"] });
  });

  test("a fifth player watches instead of overfilling a team", () => {
    let state = initialState;
    for (const id of ["p1", "p2", "p3", "p4"]) state = join(state, id);
    // p4 drops; their seat is held for their return, so p5 has no room.
    state = hostReducer(state, {
      type: "__PLAYER_LEFT__",
      payload: { playerId: "p4" },
    });
    state = join(state, "p5");
    expect(state.teams.a).toHaveLength(2);
    expect(state.teams.b).toHaveLength(2);
    expect(state.teams.a.concat(state.teams.b)).not.toContain("p5");
  });

  test("a player removed after timing out gives their seat back", () => {
    let state = join(join(initialState, "p1"), "p2");
    state = hostReducer(state, {
      type: "__PLAYER_REMOVED__",
      payload: { playerId: "p2" },
    });
    expect(lobbyNeedsSync(state)).toBe(true);
    state = hostReducer(state, { type: "SYNC_LOBBY" });
    expect(state.teams.b).toEqual([]);
  });

  test("SYNC_LOBBY is a no-op once the lobby is in order", () => {
    const state = join(initialState, "p1");
    expect(gameReducer(state, { type: "SYNC_LOBBY" })).toBe(state);
  });

  test("starting seats a player the lobby had not caught up with", () => {
    // Joined, but no SYNC_LOBBY yet.
    const joined = hostReducer(initialState, {
      type: "__PLAYER_JOINED__",
      payload: { id: "p1", name: "Ana" },
    });
    const state = gameReducer(joined, { type: "START_GAME", playerId: "p1" });
    expect(state.seats.p1).toBeDefined();
    expect(state.hands.p1).toHaveLength(7);
  });

  test("ids that are not real players cannot be injected through actions", () => {
    // The old game-level PLAYER_JOINED let any phone add players.
    const state = join(initialState, "p1");
    const after = gameReducer(state, {
      type: "PLAYER_JOINED",
      payload: { id: "ghost" },
    } as unknown as Parameters<typeof gameReducer>[1]);
    expect(after).toBe(state);
  });
});

describe("round flow", () => {
  test("round 1 is opened by the double-six holder, who is recorded as the leader", () => {
    const state = gameReducer(join(initialState, "p1"), {
      type: "START_GAME",
      playerId: "p1",
    });
    const holder = Object.entries(state.hands).find(([, h]) =>
      h.some((t) => t.id === "6-6"),
    )![0];
    expect(state.currentTurn).toBe(holder);
    expect(state.roundStarter).toBe(holder);
  });

  test("a tied tranque awards nothing to either team", () => {
    // Board ends 0/0 and nobody holds a 0. Each team has 5 pips left.
    const state = midGame(
      {
        p1: [tile(1, 2)],
        b1: [tile(1, 2)],
        p2: [tile(1, 1)],
        b2: [tile(1, 1)],
      },
      {
        boardEnds: { left: 0, right: 0 },
        board: [{ tile: tile(0, 0), flipped: false }],
        currentTurn: "b2",
        consecutivePasses: 3,
        roundStarter: "b1",
        scores: { a: 10, b: 20 },
      },
    );

    const end = gameReducer(state, { type: "PASS", playerId: "b2" });
    expect(end.phase).toBe("round_end");
    expect(end.lastRoundResult).toMatchObject({
      reason: "tranque",
      winner: null,
      pointsAwarded: 0,
    });
    expect(end.scores).toEqual({ a: 10, b: 20 });
    // Whoever led this round leads again; no team gets it for free.
    expect(end.roundStarter).toBe("b1");
  });

  test("a won tranque scores the pip difference to the lighter team", () => {
    const state = midGame(
      {
        p1: [tile(1, 1)],
        b1: [tile(5, 6)],
        p2: [tile(1, 2)],
        b2: [tile(3, 3)],
      },
      {
        boardEnds: { left: 0, right: 0 },
        board: [{ tile: tile(0, 0), flipped: false }],
        currentTurn: "b2",
        consecutivePasses: 3,
      },
    );
    const end = gameReducer(state, { type: "PASS", playerId: "b2" });
    // a: 2 + 3 = 5, b: 11 + 6 = 17.
    expect(end.lastRoundResult).toMatchObject({ winner: "a", pointsAwarded: 12 });
    // The lighter hand on the winning team leads next.
    expect(end.roundStarter).toBe("p1");
  });

  test("going out scores the opponents' pips", () => {
    const state = midGame(
      {
        p1: [tile(4, 5)],
        b1: [tile(6, 6)],
        p2: [tile(1, 1)],
        b2: [tile(2, 3)],
      },
      {
        boardEnds: { left: 4, right: 0 },
        board: [{ tile: tile(0, 4), flipped: true }],
        currentTurn: "p1",
      },
    );
    const end = gameReducer(state, {
      type: "PLAY_TILE",
      payload: { tileId: "4-5", end: "left" },
      playerId: "p1",
    });
    expect(end.lastRoundResult).toMatchObject({
      reason: "domino",
      winner: "a",
      pointsAwarded: 17,
      winnerId: "p1",
    });
  });

  test("a player cannot pass while holding a playable tile", () => {
    const state = midGame(
      { p1: [tile(4, 5)], b1: [], p2: [], b2: [] },
      { boardEnds: { left: 4, right: 0 }, currentTurn: "p1" },
    );
    expect(gameReducer(state, { type: "PASS", playerId: "p1" })).toBe(state);
  });

  test("only a finished game can be reset", () => {
    const playing = midGame({ p1: [], b1: [], p2: [], b2: [] });
    expect(gameReducer(playing, { type: "RESET_GAME", playerId: "p1" })).toBe(
      playing,
    );

    const over = { ...playing, phase: "game_over" as const };
    const reset = gameReducer(over, { type: "RESET_GAME", playerId: "p1" });
    expect(reset.phase).toBe("lobby");
    expect(reset.teams.a.concat(reset.teams.b).sort()).toEqual(["p1", "p2"]);
  });
});

describe("getLegalTiles", () => {
  test("only the double-six may open round 1", () => {
    const hand = [tile(1, 2), tile(6, 6), tile(3, 3)];
    expect(
      getLegalTiles(hand, { boardEnds: null, roundNumber: 1 }).map((t) => t.id),
    ).toEqual(["6-6"]);
    expect(getLegalTiles(hand, { boardEnds: null, roundNumber: 2 })).toHaveLength(3);
  });
});

describe("chooseBotMove", () => {
  test("does nothing off its turn", () => {
    const state = midGame(
      { p1: [], b1: [tile(1, 1)], p2: [], b2: [] },
      { currentTurn: "p1" },
    );
    expect(chooseBotMove(state, "b1")).toBeNull();
  });

  test("passes when nothing fits", () => {
    const state = midGame(
      { p1: [], b1: [tile(1, 1)], p2: [], b2: [] },
      { currentTurn: "b1", boardEnds: { left: 5, right: 6 } },
    );
    expect(chooseBotMove(state, "b1")).toEqual({ type: "PASS", playerId: "b1" });
  });

  test("plays its heaviest legal tile, and the reducer accepts it", () => {
    const state = midGame(
      { p1: [tile(0, 0)], b1: [tile(5, 1), tile(5, 6), tile(2, 2)], p2: [], b2: [] },
      {
        currentTurn: "b1",
        boardEnds: { left: 5, right: 3 },
        board: [{ tile: tile(3, 5), flipped: true }],
      },
    );
    const move = chooseBotMove(state, "b1");
    expect(move).toEqual({
      type: "PLAY_TILE",
      payload: { tileId: "5-6", end: "left" },
      playerId: "b1",
    });
    const after = gameReducer(state, move!);
    expect(after).not.toBe(state);
    expect(after.currentTurn).toBe("p2");
  });

  test("opens round 1 with the double-six", () => {
    const state = midGame(
      { p1: [], b1: [tile(5, 5), tile(6, 6)], p2: [], b2: [] },
      { currentTurn: "b1", roundNumber: 1 },
    );
    expect(chooseBotMove(state, "b1")).toMatchObject({
      payload: { tileId: "6-6" },
    });
  });

  test("leaves open the number it holds most of", () => {
    // 2-4 fits both ends (2 | 4). On the left it exposes 4; on the right, 2.
    // The bot holds two 4s and no 2s, so it keeps 4 open.
    const state = midGame(
      { p1: [], b1: [tile(2, 4), tile(4, 0), tile(4, 1)], p2: [], b2: [] },
      {
        currentTurn: "b1",
        boardEnds: { left: 2, right: 4 },
        board: [
          { tile: tile(2, 6), flipped: false },
          { tile: tile(6, 4), flipped: true },
        ],
      },
    );
    expect(chooseBotMove(state, "b1")).toMatchObject({
      payload: { tileId: "2-4", end: "left" },
    });
  });

  test("bots finish whole games on their own", () => {
    // Four bots' worth of play through the real reducer must always reach a
    // round end: every move a bot picks is legal, and passes lead to tranque.
    for (let game = 0; game < 50; game++) {
      let state = gameReducer(join(initialState, "p1"), {
        type: "START_GAME",
        playerId: "p1",
      });
      for (let step = 0; step < 200 && state.phase === "playing"; step++) {
        const mover = state.currentTurn!;
        const move = chooseBotMove(state, mover)!;
        const next = gameReducer(state, move);
        expect(next).not.toBe(state);
        state = next;
      }
      expect(state.phase === "round_end" || state.phase === "game_over").toBe(
        true,
      );
    }
  });
});
