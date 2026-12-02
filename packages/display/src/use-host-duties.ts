// ─── Host Duties ────────────────────────────────────────────────────────────
// What whoever owns the runtime must do besides render: play the bot seats and
// seat players who join the lobby. On a cross-network setup that's the browser
// display, so this must run here or bot seats would stall the game. The TV
// host (packages/host/App.tsx) does the same.

import { useEffect } from "react";
import {
  chooseBotMove,
  isBot,
  lobbyNeedsSync,
  type GameAction,
  type GameState,
} from "@my-game/shared";

/** Delay before a bot plays, so the table can follow what happened. */
const BOT_MOVE_DELAY_MS = 600;

export function useHostDuties(
  state: GameState,
  dispatch: (action: GameAction) => void,
): void {
  // Joins are couch-kit's own action, which the game reducer never sees, so the
  // host tells it when someone needs a team.
  useEffect(() => {
    if (lobbyNeedsSync(state)) dispatch({ type: "SYNC_LOBBY" });
  }, [state, dispatch]);

  const botToMove =
    state.phase === "playing" &&
    state.currentTurn &&
    isBot(state, state.currentTurn)
      ? state.currentTurn
      : null;

  useEffect(() => {
    if (!botToMove) return;
    // Decided when the timer fires, from the state the turn began with. Every
    // move changes `currentTurn` or `phase`, which re-runs this effect.
    const move = chooseBotMove(state, botToMove);
    if (!move) return;
    const timer = setTimeout(() => dispatch(move), BOT_MOVE_DELAY_MS);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [botToMove, state.phase, state.roundNumber, dispatch]);
}
