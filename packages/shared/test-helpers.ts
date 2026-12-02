import { createGameReducer } from "@couch-kit/core";
import { gameReducer, type GameAction, type GameState } from "./index";

/** The reducer as the host runs it: couch-kit's join/leave handling around ours. */
export const hostReducer = createGameReducer<GameState, GameAction>(
  gameReducer,
);

/**
 * A player joining, as the host sees it: couch-kit adds them, then the host
 * notices an unseated player and dispatches SYNC_LOBBY.
 */
export function join(state: GameState, id: string, name = id): GameState {
  const joined = hostReducer(state, {
    type: "__PLAYER_JOINED__",
    payload: { id, name },
  });
  return hostReducer(joined, { type: "SYNC_LOBBY" });
}
