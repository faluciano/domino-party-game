import { describe, expect, test } from "bun:test";
import { ErrorCodes } from "@couch-kit/core";
import {
  canJoin,
  describeJoinRefusal,
  initialState,
  JoinRejections,
  MAX_HUMAN_PLAYERS,
  type GameState,
} from "./index";
import { hostReducer, join } from "./test-helpers";

const newcomer = { isReconnect: false };
const returning = { isReconnect: true };

function lobbyWith(count: number): GameState {
  let state = initialState;
  for (let i = 1; i <= count; i++) state = join(state, `p${i}`);
  return state;
}

describe("canJoin", () => {
  test("admits a new player to an empty lobby", () => {
    expect(canJoin(initialState, newcomer)).toBe(true);
  });

  test("admits new players until every human seat is taken", () => {
    expect(canJoin(lobbyWith(MAX_HUMAN_PLAYERS - 1), newcomer)).toBe(true);
    expect(canJoin(lobbyWith(MAX_HUMAN_PLAYERS), newcomer)).toEqual({
      reject: JoinRejections.TABLE_FULL,
    });
  });

  test("a player who dropped still holds their seat", () => {
    const full = lobbyWith(MAX_HUMAN_PLAYERS);
    const oneDropped = hostReducer(full, {
      type: "__PLAYER_LEFT__",
      payload: { playerId: "p1" },
    });
    expect(oneDropped.players.p1?.connected).toBe(false);
    expect(canJoin(oneDropped, newcomer)).toEqual({
      reject: JoinRejections.TABLE_FULL,
    });
    expect(canJoin(oneDropped, returning)).toBe(true);
  });

  test("a seat frees up once its player is removed", () => {
    const removed = hostReducer(lobbyWith(MAX_HUMAN_PLAYERS), {
      type: "__PLAYER_REMOVED__",
      payload: { playerId: "p1" },
    });
    expect(canJoin(removed, newcomer)).toBe(true);
  });

  test.each(["playing", "round_end", "game_over"] as const)(
    "refuses new players while the game is %s",
    (phase) => {
      const state: GameState = { ...lobbyWith(2), phase };
      expect(canJoin(state, newcomer)).toEqual({
        reject: JoinRejections.IN_PROGRESS,
      });
    },
  );

  test.each(["lobby", "playing", "round_end", "game_over"] as const)(
    "always lets a returning player back in (%s)",
    (phase) => {
      const state: GameState = { ...lobbyWith(MAX_HUMAN_PLAYERS), phase };
      expect(canJoin(state, returning)).toBe(true);
    },
  );
});

describe("describeJoinRefusal", () => {
  test("shows the host's rejection reason as sent", () => {
    expect(
      describeJoinRefusal({
        code: ErrorCodes.JOIN_REJECTED,
        message: JoinRejections.IN_PROGRESS,
      }),
    ).toBe(JoinRejections.IN_PROGRESS);
  });

  test("falls back to a generic message when the rejection has none", () => {
    expect(
      describeJoinRefusal({ code: ErrorCodes.JOIN_REJECTED, message: " " }),
    ).toBe("The host didn't let you join this game.");
  });

  test("explains a kick, with the host's reason when it gave one", () => {
    expect(
      describeJoinRefusal({ code: ErrorCodes.KICKED, message: "AFK" }),
    ).toBe("The host removed you from the game: AFK");
  });

  test("does not repeat couch-kit's default kick message", () => {
    expect(
      describeJoinRefusal({
        code: ErrorCodes.KICKED,
        message: "Removed from the game",
      }),
    ).toBe("The host removed you from the game.");
  });

  test("ignores errors that don't end the session", () => {
    expect(
      describeJoinRefusal({ code: ErrorCodes.NOT_JOINED, message: "x" }),
    ).toBeNull();
    expect(
      describeJoinRefusal({ code: ErrorCodes.FORBIDDEN_ACTION }),
    ).toBeNull();
  });
});
