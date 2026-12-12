// ─── Room Admission ─────────────────────────────────────────────────────────
// Who may join, decided by whoever owns the runtime (the TV host or the browser
// display) before couch-kit seats anyone. Without it, a phone that joined mid-
// round was added to `players` but never dealt in, and a fifth phone in the
// lobby took a seat nobody could play from.

import { ErrorCodes } from "@couch-kit/core";
import type { GameState } from "./index";

/** Human seats at the table: two teams of two. */
export const MAX_HUMAN_PLAYERS = 4;

/**
 * Rejection messages, shown to the refused player as written. Exported so the
 * controller and tests can recognise them.
 */
export const JoinRejections = {
  IN_PROGRESS:
    "A game is already in progress. Wait for it to finish, then join the next one.",
  TABLE_FULL: "All 4 seats are taken.",
} as const;

/**
 * The fields of couch-kit's `JoinContext` this rule reads. Kept structural so
 * shared does not depend on `@couch-kit/runtime`; the real context satisfies it.
 */
export interface JoinInfo {
  isReconnect: boolean;
}

/**
 * The game's `canJoin`: pass it to `GameHostProvider` and `RelayDisplayHost`.
 *
 * - A returning player always gets back in: their seat and hand are held for
 *   them, mid-round included.
 * - A new player may only join the lobby, and only while a human seat is free.
 *   Players who dropped but may still return keep their seat, so they count.
 */
export function canJoin(
  state: GameState,
  info: JoinInfo,
): true | { reject: string } {
  if (info.isReconnect) return true;
  if (state.phase !== "lobby") return { reject: JoinRejections.IN_PROGRESS };
  if (Object.keys(state.players).length >= MAX_HUMAN_PLAYERS) {
    return { reject: JoinRejections.TABLE_FULL };
  }
  return true;
}

/** What couch-kit sends with `KICKED` when the host passed no reason. */
const DEFAULT_KICK_MESSAGE = "Removed from the game";

/**
 * What the controller should say when the host refused this player, or `null`
 * for an error that does not end their session.
 *
 * `JOIN_REJECTED` carries the host's own reason (one of {@link JoinRejections}),
 * so it is shown as sent; `KICKED` gets a fixed explanation, with the host's
 * reason appended when it gave one.
 */
export function describeJoinRefusal(error: {
  code: string;
  message?: string;
}): string | null {
  switch (error.code) {
    case ErrorCodes.JOIN_REJECTED:
      return error.message?.trim() || "The host didn't let you join this game.";
    case ErrorCodes.KICKED: {
      const reason = error.message?.trim();
      // couch-kit's stand-in when the host gave no reason says nothing new.
      return reason && reason !== DEFAULT_KICK_MESSAGE
        ? `The host removed you from the game: ${reason}`
        : "The host removed you from the game.";
    }
    default:
      return null;
  }
}
