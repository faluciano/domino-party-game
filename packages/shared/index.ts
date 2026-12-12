import { IGameState, IPlayer } from "@couch-kit/core";

// ─── Tile Types ─────────────────────────────────────────────────────────────

export interface DominoTile {
  id: string;
  left: number;
  right: number;
}

export interface BoardTile {
  tile: DominoTile;
  /** "flipped" means the tile was reversed to match the board end */
  flipped: boolean;
}

// ─── Bot Type ───────────────────────────────────────────────────────────────

export interface Bot {
  id: string;
  name: string;
  team: "a" | "b";
  seat: number;
}

// ─── Round Result ───────────────────────────────────────────────────────────

export interface RoundResult {
  /** `null` when a tranque ends with both teams on the same pip count. */
  winner: "a" | "b" | null;
  reason: "domino" | "tranque";
  pointsAwarded: number;
  pipCounts: { a: number; b: number };
  /** The player/bot who won (emptied hand or had lowest pips) */
  winnerId: string | null;
}

// ─── Game State ─────────────────────────────────────────────────────────────

export interface GameState extends IGameState {
  /** Fine-grained game phase */
  phase: "lobby" | "playing" | "round_end" | "game_over";

  /** Team rosters: player/bot IDs */
  teams: { a: string[]; b: string[] };
  /** Player/bot ID -> seat index (0-3, clockwise) */
  seats: Record<string, number>;

  /** Bots in the game */
  bots: Record<string, Bot>;

  /** Player/bot ID -> tiles in hand */
  hands: Record<string, DominoTile[]>;
  /** The chain of played tiles on the board */
  board: BoardTile[];
  /** The two open ends of the chain, null before first tile is played */
  boardEnds: { left: number; right: number } | null;
  /** Index of the first tile played in the board array (shifts right on left plays) */
  centerIndex: number;

  /** Current turn: player/bot ID */
  currentTurn: string | null;
  /** Turn order (clockwise by seat: 0, 1, 2, 3) */
  turnOrder: string[];
  /** Consecutive passes (4 = tranque) */
  consecutivePasses: number;

  /** Who leads the next/current round */
  roundStarter: string | null;
  /** Current round number (1-based) */
  roundNumber: number;

  /** Cumulative team scores */
  scores: { a: number; b: number };
  /** Result of the last completed round */
  lastRoundResult: RoundResult | null;

  /** Target score to win the game */
  targetScore: number;
}

// ─── Actions ────────────────────────────────────────────────────────────────

// Joins and leaves are couch-kit's own `__PLAYER_*__` actions, handled before
// this reducer runs. The game used to define its own PLAYER_JOINED/PLAYER_LEFT
// too, but nothing dispatched them, and as ordinary action types any phone
// could send them: adding made-up players or marking real ones disconnected.
//
// Every action a phone sends is stamped with the sender's `playerId` by the
// host, overwriting whatever the phone put there, so `playerId` is trusted.

export type GameAction =
  | { type: "CHOOSE_TEAM"; payload: { team: "a" | "b" }; playerId?: string }
  | {
      type: "START_GAME";
      playerId?: string;
    }
  | {
      type: "PLAY_TILE";
      payload: { tileId: string; end: "left" | "right" };
      playerId?: string;
    }
  | { type: "PASS"; playerId?: string }
  | { type: "NEW_ROUND"; playerId?: string }
  | { type: "RESET_GAME"; playerId?: string }
  /**
   * Seats lobby players who have no team yet and drops departed ones. The
   * host dispatches it when {@link lobbyNeedsSync} says so, because joins
   * never reach this reducer. Idempotent, so a phone sending it does no harm.
   */
  | { type: "SYNC_LOBBY"; playerId?: string };

// ─── Constants ──────────────────────────────────────────────────────────────

const TARGET_SCORE = 200;
const PLAYERS_PER_TEAM = 2;
const TOTAL_PLAYERS = 4;
const TILES_PER_HAND = 7;

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Generate the full double-six domino set (28 tiles). */
export function generateAllTiles(): DominoTile[] {
  const tiles: DominoTile[] = [];
  for (let left = 0; left <= 6; left++) {
    for (let right = left; right <= 6; right++) {
      tiles.push({ id: `${left}-${right}`, left, right });
    }
  }
  return tiles;
}

/** Shuffle an array using Fisher-Yates (returns a new array). */
export function shuffleTiles(tiles: DominoTile[]): DominoTile[] {
  const arr = [...tiles];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Calculate total pip count for a hand. */
export function calculatePipCount(hand: DominoTile[]): number {
  return hand.reduce((sum, t) => sum + t.left + t.right, 0);
}

/** Check if a tile can be played on either end. */
export function canPlayTile(
  tile: DominoTile,
  boardEnds: { left: number; right: number } | null,
): { left: boolean; right: boolean } {
  // First tile can always be played
  if (!boardEnds) return { left: true, right: true };

  const matchesLeft =
    tile.left === boardEnds.left || tile.right === boardEnds.left;
  const matchesRight =
    tile.left === boardEnds.right || tile.right === boardEnds.right;

  return { left: matchesLeft, right: matchesRight };
}

/** Get all playable tiles from a hand given the current board ends. */
export function getPlayableTiles(
  hand: DominoTile[],
  boardEnds: { left: number; right: number } | null,
): DominoTile[] {
  return hand.filter((tile) => {
    const { left, right } = canPlayTile(tile, boardEnds);
    return left || right;
  });
}

/**
 * The tiles a player may legally play right now: those matching an open end,
 * narrowed to the double-six when it must open the first round.
 */
export function getLegalTiles(
  hand: DominoTile[],
  state: Pick<GameState, "boardEnds" | "roundNumber">,
): DominoTile[] {
  const playable = getPlayableTiles(hand, state.boardEnds);
  if (!state.boardEnds && state.roundNumber === 1) {
    return playable.filter((t) => t.id === "6-6");
  }
  return playable;
}

/** Get which team a player/bot belongs to. */
export function getTeam(
  // Narrow to the fields actually read, so a projected client view (which has
  // no `hands`) can use these too.
  state: Pick<GameState, "teams">,
  id: string,
): "a" | "b" | null {
  if (state.teams.a.includes(id)) return "a";
  if (state.teams.b.includes(id)) return "b";
  return null;
}

/** Check if an ID belongs to a bot. */
export function isBot(state: Pick<GameState, "bots">, id: string): boolean {
  return id in state.bots;
}

/** Get display name for a player or bot. */
export function getDisplayName(
  state: Pick<GameState, "players" | "bots">,
  id: string,
): string {
  if (state.bots[id]) return state.bots[id].name;
  if (state.players[id]) return state.players[id].name;
  return "Unknown";
}

/** Dominican bot names. */
const BOT_NAMES = ["Ramon", "Yolanda", "Miguelina", "Bienvenido"];

// ─── Initial State ──────────────────────────────────────────────────────────

export const initialState: GameState = {
  status: "lobby",
  players: {},
  phase: "lobby",
  teams: { a: [], b: [] },
  seats: {},
  bots: {},
  hands: {},
  board: [],
  boardEnds: null,
  centerIndex: 0,
  currentTurn: null,
  turnOrder: [],
  consecutivePasses: 0,
  roundStarter: null,
  roundNumber: 0,
  scores: { a: 0, b: 0 },
  lastRoundResult: null,
  targetScore: TARGET_SCORE,
};

// ─── Reducer Helpers ────────────────────────────────────────────────────────

function assignSeatAndTeam(state: GameState, playerId: string): GameState {
  // Count humans in each team
  const humansInA = state.teams.a.filter((id) => !state.bots[id]).length;
  const humansInB = state.teams.b.filter((id) => !state.bots[id]).length;

  // Auto-assign to the team with fewer humans
  let team: "a" | "b";
  if (humansInA <= humansInB) {
    team = "a";
  } else {
    team = "b";
  }

  // Both teams full: the player watches. A third member would have no seat,
  // and so no hand, once the game starts.
  if (humansInA >= PLAYERS_PER_TEAM && humansInB >= PLAYERS_PER_TEAM) {
    return state;
  }

  return {
    ...state,
    teams: {
      ...state.teams,
      [team]: [...state.teams[team], playerId],
    },
  };
}

/**
 * The lobby as it should be: every team member still in the game, and every
 * connected player on a team while there is room.
 *
 * Joins are couch-kit's `__PLAYER_JOINED__`, which this reducer never sees, so
 * the hosts dispatch SYNC_LOBBY to apply this. Without it a player who never
 * tapped "Join A/B" sat out the game they started, and a player who timed out
 * kept their seat forever as "Unknown".
 *
 * Returns `state` itself when nothing changes.
 */
function normalizeLobby(state: GameState): GameState {
  if (state.phase !== "lobby") return state;

  const stillHere = (id: string) => id in state.players || id in state.bots;
  let next = state;
  if (!state.teams.a.every(stillHere) || !state.teams.b.every(stillHere)) {
    next = {
      ...state,
      teams: {
        a: state.teams.a.filter(stillHere),
        b: state.teams.b.filter(stillHere),
      },
    };
  }

  for (const [id, player] of Object.entries(next.players)) {
    if (player.connected && getTeam(next, id) === null) {
      next = assignSeatAndTeam(next, id);
    }
  }
  return next;
}

/**
 * Whether the host should dispatch SYNC_LOBBY: someone joined or left the
 * lobby since the last one.
 */
export function lobbyNeedsSync(state: GameState): boolean {
  return normalizeLobby(state) !== state;
}

function fillBotsAndAssignSeats(state: GameState): GameState {
  const newTeams = { a: [...state.teams.a], b: [...state.teams.b] };
  let newBots: Record<string, Bot> = {};
  let botIndex = 0;

  // Remove any existing bots from teams
  for (const botId of Object.keys(state.bots)) {
    newTeams.a = newTeams.a.filter((id) => id !== botId);
    newTeams.b = newTeams.b.filter((id) => id !== botId);
  }

  // Fill team A to 2 members
  while (newTeams.a.length < PLAYERS_PER_TEAM) {
    const usedNames = Object.values(newBots).map((b) => b.name);
    while (usedNames.includes(BOT_NAMES[botIndex] || `Bot ${botIndex + 1}`)) {
      botIndex++;
    }
    const name = BOT_NAMES[botIndex] || `Bot ${botIndex + 1}`;
    const botId = `bot_${botIndex}`;
    newBots[botId] = { id: botId, name, team: "a", seat: -1 };
    newTeams.a.push(botId);
    botIndex++;
  }

  // Fill team B to 2 members
  while (newTeams.b.length < PLAYERS_PER_TEAM) {
    const usedNames = Object.values(newBots).map((b) => b.name);
    while (usedNames.includes(BOT_NAMES[botIndex] || `Bot ${botIndex + 1}`)) {
      botIndex++;
    }
    const name = BOT_NAMES[botIndex] || `Bot ${botIndex + 1}`;
    const botId = `bot_${botIndex}`;
    newBots[botId] = { id: botId, name, team: "b", seat: -1 };
    newTeams.b.push(botId);
    botIndex++;
  }

  // Assign seats: 0,2 = Team A (partners across), 1,3 = Team B
  const seats: Record<string, number> = {};
  seats[newTeams.a[0]] = 0;
  seats[newTeams.b[0]] = 1;
  seats[newTeams.a[1]] = 2;
  seats[newTeams.b[1]] = 3;

  // Update bot seat values
  for (const botId of Object.keys(newBots)) {
    if (seats[botId] !== undefined) {
      newBots[botId] = { ...newBots[botId], seat: seats[botId] };
    }
  }

  return {
    ...state,
    teams: newTeams,
    bots: newBots,
    seats,
  };
}

/**
 * Deals a fresh shuffle. The shuffle happens here, not in the action, because
 * the reducer runs only on the host: a client that supplied the deck could deal
 * itself the hand of its choosing. This makes the reducer non-deterministic, so
 * replaying an action log will not reproduce a deal — the state snapshot is the
 * source of truth, not the log.
 */
function dealTiles(state: GameState): GameState {
  const shuffledTiles = shuffleTiles(generateAllTiles());

  // Build turn order by seat: 0, 1, 2, 3
  const seatToPlayer: Record<number, string> = {};
  for (const [id, seat] of Object.entries(state.seats)) {
    seatToPlayer[seat] = id;
  }
  const turnOrder = [0, 1, 2, 3].map((seat) => seatToPlayer[seat]);

  // Deal 7 tiles to each player/bot in seat order
  const hands: Record<string, DominoTile[]> = {};
  for (let i = 0; i < TOTAL_PLAYERS; i++) {
    const playerId = turnOrder[i];
    hands[playerId] = shuffledTiles.slice(
      i * TILES_PER_HAND,
      (i + 1) * TILES_PER_HAND,
    );
  }

  return { ...state, hands, turnOrder };
}

function findFirstPlayer(state: GameState): string {
  // First round: whoever has the double-six (la mula) goes first
  if (state.roundNumber === 1) {
    for (const [playerId, hand] of Object.entries(state.hands)) {
      if (hand.some((t) => t.id === "6-6")) {
        return playerId;
      }
    }
  }

  // Subsequent rounds: the winner of the previous round starts
  if (state.roundStarter) {
    // Verify this player is actually in the game (has a hand dealt)
    if (
      state.hands[state.roundStarter] &&
      state.hands[state.roundStarter].length > 0
    ) {
      return state.roundStarter;
    }
    // If roundStarter is on a team, find their partner or teammate
    const team = getTeam(state, state.roundStarter);
    if (team) {
      const teammate = state.teams[team].find(
        (id) =>
          id !== state.roundStarter &&
          state.hands[id] &&
          state.hands[id].length > 0,
      );
      if (teammate) return teammate;
    }
  }

  // Fallback: first player in turn order who has a hand
  for (const pid of state.turnOrder) {
    if (state.hands[pid] && state.hands[pid].length > 0) {
      return pid;
    }
  }

  // Ultimate fallback
  return state.turnOrder[0];
}

function advanceTurn(state: GameState): string {
  const idx = state.turnOrder.indexOf(state.currentTurn!);
  const nextIdx = (idx + 1) % state.turnOrder.length;
  return state.turnOrder[nextIdx];
}

function resolveRoundEnd(
  state: GameState,
  reason: "domino" | "tranque",
  winnerId: string | null,
): GameState {
  // Calculate pip counts per team
  const pipCounts = { a: 0, b: 0 };
  for (const [id, hand] of Object.entries(state.hands)) {
    const team = getTeam(state, id);
    if (team) {
      pipCounts[team] += calculatePipCount(hand);
    }
  }

  let winnerTeam: "a" | "b" | null;
  let pointsAwarded: number;

  if (reason === "domino") {
    // Winner's team scores the opponents' total pips
    winnerTeam = getTeam(state, winnerId!)!;
    const loserTeam = winnerTeam === "a" ? "b" : "a";
    pointsAwarded = pipCounts[loserTeam];
  } else {
    // Tranque: team with fewer pips wins, scores the difference
    if (pipCounts.a < pipCounts.b) {
      winnerTeam = "a";
      pointsAwarded = pipCounts.b - pipCounts.a;
    } else if (pipCounts.b < pipCounts.a) {
      winnerTeam = "b";
      pointsAwarded = pipCounts.a - pipCounts.b;
    } else {
      // Exact tie: nobody wins and nobody scores. This used to be a nominal
      // Team A win, which the screens announced as "Team A wins +0" and which
      // handed Team A the next lead.
      winnerTeam = null;
      pointsAwarded = 0;
    }
  }

  const newScores = {
    a: state.scores.a + (winnerTeam === "a" ? pointsAwarded : 0),
    b: state.scores.b + (winnerTeam === "b" ? pointsAwarded : 0),
  };

  const roundResult: RoundResult = {
    winner: winnerTeam,
    reason,
    pointsAwarded,
    pipCounts,
    winnerId,
  };

  const isGameOver =
    newScores.a >= state.targetScore || newScores.b >= state.targetScore;

  // For tranque with no specific winnerId, find the player on winning team
  // with the lowest individual pip count to be the round starter
  let roundStarterId: string | null;
  if (winnerId) {
    roundStarterId = winnerId;
  } else if (winnerTeam === null) {
    // Tied tranque: whoever led this round leads again.
    roundStarterId = state.roundStarter;
  } else {
    // Tranque: find the player on the winning team with lowest pips
    let bestId = state.teams[winnerTeam][0];
    let bestPips = Infinity;
    for (const memberId of state.teams[winnerTeam]) {
      const hand = state.hands[memberId];
      if (hand) {
        const pips = calculatePipCount(hand);
        if (pips < bestPips) {
          bestPips = pips;
          bestId = memberId;
        }
      }
    }
    roundStarterId = bestId;
  }

  return {
    ...state,
    phase: isGameOver ? "game_over" : "round_end",
    status: isGameOver ? "ended" : "playing",
    scores: newScores,
    lastRoundResult: roundResult,
    currentTurn: null,
    roundStarter: roundStarterId,
  };
}

// ─── Reducer ────────────────────────────────────────────────────────────────

export const gameReducer = (
  state: GameState,
  action: GameAction,
): GameState => {
  switch (action.type) {
    case "SYNC_LOBBY":
      return normalizeLobby(state);

    // ── Lobby Actions ───────────────────────────────────────────────────

    case "CHOOSE_TEAM": {
      const playerId = action.playerId;
      if (!playerId || state.phase !== "lobby") return state;

      const targetTeam = action.payload.team;

      // Check target team isn't full of humans
      const humansInTarget = state.teams[targetTeam].filter(
        (id) => !state.bots[id],
      ).length;
      if (humansInTarget >= PLAYERS_PER_TEAM) return state;

      // Remove player from current team, add to target
      const newTeams = {
        a: state.teams.a.filter((id) => id !== playerId),
        b: state.teams.b.filter((id) => id !== playerId),
      };
      newTeams[targetTeam] = [...newTeams[targetTeam], playerId];

      return { ...state, teams: newTeams };
    }

    // ── Game Flow ───────────────────────────────────────────────────────

    case "START_GAME": {
      if (state.phase !== "lobby" && state.phase !== "round_end") return state;

      // Need at least 1 connected human
      const connectedHumans = Object.values(state.players).filter(
        (p) => p.connected,
      ).length;
      if (connectedHumans === 0) return state;

      // Seat anyone the lobby has not caught up with, then fill empty seats
      // with bots.
      let newState = fillBotsAndAssignSeats(normalizeLobby(state));

      // Deal tiles
      newState = dealTiles(newState);

      const roundNumber = state.phase === "lobby" ? 1 : state.roundNumber + 1;

      newState = {
        ...newState,
        roundNumber,
        phase: "playing",
        status: "playing",
        board: [],
        boardEnds: null,
        centerIndex: 0,
        consecutivePasses: 0,
        lastRoundResult: null,
      };

      const firstPlayer = findFirstPlayer(newState);
      newState = {
        ...newState,
        currentTurn: firstPlayer,
        roundStarter: firstPlayer,
      };

      return newState;
    }

    case "PLAY_TILE": {
      if (state.phase !== "playing") return state;

      const playerId = action.playerId;
      if (!playerId || playerId !== state.currentTurn) return state;

      const { tileId, end } = action.payload;
      const hand = state.hands[playerId];
      if (!hand) return state;

      const tileIndex = hand.findIndex((t) => t.id === tileId);
      if (tileIndex === -1) return state;

      const tile = hand[tileIndex];

      // Validate the tile can be played on the chosen end
      const playability = canPlayTile(tile, state.boardEnds);
      if (!playability[end]) return state;

      // Determine orientation and new board ends
      let boardTile: BoardTile;
      let newBoardEnds: { left: number; right: number };

      if (!state.boardEnds) {
        // First tile on the board — in round 1, must be double-six (la mula)
        if (state.roundNumber === 1 && tile.id !== "6-6") return state;
        boardTile = { tile, flipped: false };
        newBoardEnds = { left: tile.left, right: tile.right };
      } else if (end === "left") {
        const connectValue = state.boardEnds.left;
        if (tile.right === connectValue) {
          boardTile = { tile, flipped: false };
          newBoardEnds = { ...state.boardEnds, left: tile.left };
        } else {
          boardTile = { tile, flipped: true };
          newBoardEnds = { ...state.boardEnds, left: tile.right };
        }
      } else {
        const connectValue = state.boardEnds.right;
        if (tile.left === connectValue) {
          boardTile = { tile, flipped: false };
          newBoardEnds = { ...state.boardEnds, right: tile.right };
        } else {
          boardTile = { tile, flipped: true };
          newBoardEnds = { ...state.boardEnds, right: tile.left };
        }
      }

      // Add tile to the appropriate end of the board
      const newBoard =
        end === "left"
          ? [boardTile, ...state.board]
          : [...state.board, boardTile];

      // Track center index: left prepends shift the original first tile right.
      // The very first tile on the board is always the center (index 0).
      const newCenterIndex =
        end === "left" && state.board.length > 0
          ? state.centerIndex + 1
          : state.centerIndex;

      // Remove tile from hand
      const newHand = [...hand];
      newHand.splice(tileIndex, 1);

      let newState: GameState = {
        ...state,
        hands: { ...state.hands, [playerId]: newHand },
        board: newBoard,
        boardEnds: newBoardEnds,
        centerIndex: newCenterIndex,
        consecutivePasses: 0,
      };

      // Check if player emptied their hand (domino!)
      if (newHand.length === 0) {
        return resolveRoundEnd(newState, "domino", playerId);
      }

      // Advance turn
      newState = { ...newState, currentTurn: advanceTurn(newState) };
      return newState;
    }

    case "PASS": {
      if (state.phase !== "playing") return state;

      const playerId = action.playerId;
      if (!playerId || playerId !== state.currentTurn) return state;

      // Validate: player must have no playable tiles
      const hand = state.hands[playerId];
      if (!hand) return state;

      const playable = getPlayableTiles(hand, state.boardEnds);
      if (playable.length > 0) return state;

      const newPasses = state.consecutivePasses + 1;

      // Check for tranque (all 4 players passed consecutively)
      if (newPasses >= TOTAL_PLAYERS) {
        return resolveRoundEnd(
          { ...state, consecutivePasses: newPasses },
          "tranque",
          null,
        );
      }

      return {
        ...state,
        consecutivePasses: newPasses,
        currentTurn: advanceTurn(state),
      };
    }

    case "NEW_ROUND": {
      if (state.phase !== "round_end") return state;

      let newState: GameState = {
        ...state,
        board: [],
        boardEnds: null,
        centerIndex: 0,
        consecutivePasses: 0,
        lastRoundResult: null,
      };

      newState = dealTiles(newState);

      const roundNumber = state.roundNumber + 1;
      newState = {
        ...newState,
        roundNumber,
        phase: "playing",
        status: "playing",
      };

      const firstPlayer = findFirstPlayer(newState);
      newState = {
        ...newState,
        currentTurn: firstPlayer,
        roundStarter: firstPlayer,
      };

      return newState;
    }

    case "RESET_GAME": {
      // Only a finished game goes back to the lobby. Any phone can send this,
      // and mid-game it would throw away everyone's round.
      if (state.phase !== "game_over") return state;

      // Preserve connected players, reset everything else
      const resetPlayers: Record<string, IPlayer> = {};
      for (const [id, player] of Object.entries(state.players)) {
        if (player.connected) {
          resetPlayers[id] = player;
        }
      }

      let newState: GameState = {
        ...initialState,
        players: resetPlayers,
      };

      // Re-assign teams for connected players
      for (const id of Object.keys(resetPlayers)) {
        newState = assignSeatAndTeam(newState, id);
      }

      return newState;
    }

    default:
      return state;
  }
};

// ─── Bots ─────────────────────────────────────────────────────────────────

/**
 * A bot's move for the current turn, or `null` when it is not that bot's turn.
 *
 * Dumps its heaviest tile first — the pips left in hand are what the other
 * team scores — preferring a double on a tie, since doubles fit only one
 * number and get stuck. When the tile fits either end, it leaves open the
 * number it holds most of, so it can follow up.
 */
export function chooseBotMove(
  state: GameState,
  botId: string,
): Extract<GameAction, { type: "PLAY_TILE" } | { type: "PASS" }> | null {
  if (state.phase !== "playing" || state.currentTurn !== botId) return null;
  const hand = state.hands[botId];
  if (!hand) return null;

  const legal = getLegalTiles(hand, state);
  if (legal.length === 0) return { type: "PASS", playerId: botId };

  const weight = (t: DominoTile) =>
    (t.left + t.right) * 2 + (t.left === t.right ? 1 : 0);
  const tile = legal.reduce((best, t) => (weight(t) > weight(best) ? t : best));

  const fits = canPlayTile(tile, state.boardEnds);
  let end: "left" | "right" = fits.left ? "left" : "right";
  if (state.boardEnds && fits.left && fits.right) {
    const rest = hand.filter((t) => t.id !== tile.id);
    const holding = (n: number) =>
      rest.filter((t) => t.left === n || t.right === n).length;
    // The number a tile leaves open is its other half.
    const exposed = (connect: number) =>
      tile.left === connect ? tile.right : tile.left;
    end =
      holding(exposed(state.boardEnds.right)) >
      holding(exposed(state.boardEnds.left))
        ? "right"
        : "left";
  }

  return {
    type: "PLAY_TILE",
    payload: { tileId: tile.id, end },
    playerId: botId,
  };
}

// ─── Client View ───────────────────────────────────────────────────
// What one player is allowed to receive.
//
// `hands` holds every player's tiles. Broadcasting it and letting the
// controller pick out its own entry hid opponents' tiles from the UI but not
// from the device — any player could read them from devtools. Projecting here
// means the tiles a player must not see never reach their phone.

/** Per-player projection of {@link GameState}: own tiles only. */
export interface DominoClientView extends Omit<GameState, "hands"> {
  /** This player's tiles. Everyone else's stay on the host. */
  myHand: DominoTile[];
  /** Tiles remaining per player/bot, which the table shows anyway. */
  handCounts: Record<string, number>;
}

/** A view for a client that has not received state yet. */
export const emptyClientView: DominoClientView = (() => {
  const { hands: _hands, ...rest } = initialState;
  return { ...rest, myHand: [], handCounts: {} };
})();

/**
 * Projects game state for one player. Pass to `GameHostRuntimeConfig.project`.
 *
 * Hand *sizes* are public — the table displays them — so they are kept; the
 * tiles themselves are not.
 */
export function createClientView(
  state: GameState,
  playerId: string,
): DominoClientView {
  const { hands, ...rest } = state;
  const handCounts: Record<string, number> = {};
  for (const [id, tiles] of Object.entries(hands)) {
    handCounts[id] = tiles.length;
  }
  return { ...rest, myHand: hands[playerId] ?? [], handCounts };
}

export {
  canJoin,
  describeJoinRefusal,
  JoinRejections,
  MAX_HUMAN_PLAYERS,
  type JoinInfo,
} from "./admission";
