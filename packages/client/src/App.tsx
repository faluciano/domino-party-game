import { useMemo, useRef, useState } from "react";
import {
  useGameClient,
  createAutoTransport,
  useRelayRoom,
  useDebugPanel,
  describeRelayError,
  normalizeRoomCode,
  type AutoTransport,
} from "@couch-kit/client";
import { DebugOverlay } from "@couch-kit/devtools";
import {
  emptyClientView,
  DominoClientView,
  GameAction,
  DominoTile,
  canPlayTile,
  getLegalTiles,
  getTeam,
  getDisplayName,
  isBot,
  calculatePipCount,
  describeJoinRefusal,
} from "@my-game/shared";
import { JoinScreen } from "./JoinScreen";

// ─── Transport ──────────────────────────────────────────────────────────────
// One build serves both ways to play. Bundled into the TV app, the page is
// served over http from a LAN address and talks to the TV directly. Hosted,
// it joins the browser display through the relay by room code: `?room=CODE`
// (what the display's QR links to) or typed on the join screen.
//
// The relay comes from build config only. It used to be overridable with
// `?relay=`, but a relay named in a link is one anyone can name, and the phone
// would hand its session secret to it.

/** Protocol logging and the couch-kit debug overlay, in dev builds only. */
const SHOW_DEBUG = import.meta.env.DEV;

const RELAY_URL =
  import.meta.env.VITE_RELAY_URL ??
  "wss://couch-kit-relay.faluciano.workers.dev";

// ─── Tile Component ─────────────────────────────────────────────────────────

function DotPattern({ value }: { value: number }) {
  // Pip positions for each value on a half-tile (relative to a 40x40 area)
  const positions: Record<number, [number, number][]> = {
    0: [],
    1: [[20, 20]],
    2: [
      [12, 12],
      [28, 28],
    ],
    3: [
      [12, 12],
      [20, 20],
      [28, 28],
    ],
    4: [
      [12, 12],
      [28, 12],
      [12, 28],
      [28, 28],
    ],
    5: [
      [12, 12],
      [28, 12],
      [20, 20],
      [12, 28],
      [28, 28],
    ],
    6: [
      [12, 10],
      [28, 10],
      [12, 20],
      [28, 20],
      [12, 30],
      [28, 30],
    ],
  };

  const dots = positions[value] || [];

  return (
    <svg
      width="40"
      height="40"
      viewBox="0 0 40 40"
      xmlns="http://www.w3.org/2000/svg"
      style={{ display: "block" }}
    >
      {dots.map(([cx, cy], i) => (
        <circle key={i} cx={cx} cy={cy} r="4" fill="white" />
      ))}
    </svg>
  );
}

function TileView({
  tile,
  selected,
  playable,
  onClick,
  small,
}: {
  tile: DominoTile;
  selected?: boolean;
  playable?: boolean;
  onClick?: () => void;
  small?: boolean;
}) {
  const size = small ? 0.7 : 1;
  const width = 42 * size;
  const height = 76 * size;

  return (
    <div
      onClick={onClick}
      style={{
        width: `${width}px`,
        height: `${height}px`,
        backgroundColor: selected
          ? "#2563eb"
          : playable
            ? "#1e3a5f"
            : "#333333",
        border: `2px solid ${
          selected ? "#60a5fa" : playable ? "#3b82f6" : "#555555"
        }`,
        borderRadius: `${5 * size}px`,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        cursor: onClick ? "pointer" : "default",
        opacity: playable || selected ? 1 : 0.5,
        transition: "all 0.15s",
        flexShrink: 0,
      }}
    >
      <div
        style={{
          transform: `scale(${size * 0.85})`,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
        }}
      >
        <DotPattern value={tile.left} />
        <div
          style={{
            width: "30px",
            height: "2px",
            backgroundColor: "#666",
            margin: "2px 0",
          }}
        />
        <DotPattern value={tile.right} />
      </div>
    </div>
  );
}

// ─── Lobby Screen ───────────────────────────────────────────────────────────

function LobbyScreen({
  state,
  playerId,
  sendAction,
}: {
  state: DominoClientView;
  playerId: string | null;
  sendAction: (action: GameAction) => void;
}) {
  const myTeam = playerId ? getTeam(state, playerId) : null;
  const connectedHumans = Object.values(state.players).filter(
    (p) => p.connected,
  ).length;

  const handleChooseTeam = (team: "a" | "b") => {
    sendAction({ type: "CHOOSE_TEAM", payload: { team } });
  };

  const handleStartGame = () => {
    // The host shuffles and deals. A client-supplied deck let a player choose
    // their own hand.
    sendAction({ type: "START_GAME" });
  };

  const renderTeamSlots = (team: "a" | "b") => {
    const members = state.teams[team];
    const slots = [];

    for (let i = 0; i < 2; i++) {
      const memberId = members[i];
      if (memberId) {
        const isSelf = memberId === playerId;
        const name = getDisplayName(state, memberId);
        const isBotPlayer = isBot(state, memberId);
        slots.push(
          <div
            key={i}
            style={{
              padding: "8px 12px",
              backgroundColor: isSelf ? "#1e3a5f" : "#2a2a2a",
              borderRadius: "8px",
              marginBottom: "4px",
              border: isSelf ? "1px solid #3b82f6" : "1px solid #444",
              fontSize: "0.9rem",
            }}
          >
            {name} {isBotPlayer ? "(Bot)" : ""} {isSelf ? "(You)" : ""}
          </div>,
        );
      } else {
        slots.push(
          <div
            key={i}
            style={{
              padding: "8px 12px",
              backgroundColor: "#1a1a1a",
              borderRadius: "8px",
              marginBottom: "4px",
              border: "1px dashed #444",
              fontSize: "0.9rem",
              color: "#666",
            }}
          >
            Empty (bot will fill)
          </div>,
        );
      }
    }
    return slots;
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        padding: "20px",
        flex: 1,
        justifyContent: "center",
      }}
    >
      <h1 style={{ fontSize: "1.5rem", marginBottom: "8px" }}>Domino</h1>
      <p style={{ color: "#888", marginBottom: "20px", fontSize: "0.85rem" }}>
        {connectedHumans}/4 players connected
      </p>

      <div
        style={{
          display: "flex",
          gap: "16px",
          width: "100%",
          maxWidth: "360px",
          marginBottom: "24px",
        }}
      >
        {/* Team A */}
        <div style={{ flex: 1 }}>
          <div
            style={{
              textAlign: "center",
              fontWeight: "bold",
              marginBottom: "8px",
              color: "#f59e0b",
              fontSize: "0.9rem",
            }}
          >
            Team A
          </div>
          {renderTeamSlots("a")}
          {myTeam !== "a" && (
            <button
              onClick={() => handleChooseTeam("a")}
              style={{
                width: "100%",
                padding: "8px",
                marginTop: "8px",
                backgroundColor: "#f59e0b",
                color: "black",
                border: "none",
                borderRadius: "8px",
                fontWeight: "bold",
                cursor: "pointer",
                fontSize: "0.85rem",
              }}
            >
              Join A
            </button>
          )}
        </div>

        {/* Team B */}
        <div style={{ flex: 1 }}>
          <div
            style={{
              textAlign: "center",
              fontWeight: "bold",
              marginBottom: "8px",
              color: "#3b82f6",
              fontSize: "0.9rem",
            }}
          >
            Team B
          </div>
          {renderTeamSlots("b")}
          {myTeam !== "b" && (
            <button
              onClick={() => handleChooseTeam("b")}
              style={{
                width: "100%",
                padding: "8px",
                marginTop: "8px",
                backgroundColor: "#3b82f6",
                color: "white",
                border: "none",
                borderRadius: "8px",
                fontWeight: "bold",
                cursor: "pointer",
                fontSize: "0.85rem",
              }}
            >
              Join B
            </button>
          )}
        </div>
      </div>

      {connectedHumans >= 1 && (
        <button
          onClick={handleStartGame}
          style={{
            padding: "14px 40px",
            backgroundColor: "#22c55e",
            color: "white",
            border: "none",
            borderRadius: "12px",
            fontSize: "1.1rem",
            fontWeight: "bold",
            cursor: "pointer",
            boxShadow: "0 4px 12px rgba(34, 197, 94, 0.3)",
          }}
        >
          Start Game
        </button>
      )}
    </div>
  );
}

// ─── Playing Screen ─────────────────────────────────────────────────────────

function PlayingScreen({
  state,
  playerId,
  sendAction,
}: {
  state: DominoClientView;
  playerId: string | null;
  sendAction: (action: GameAction) => void;
}) {
  const [selectedTileId, setSelectedTileId] = useState<string | null>(null);

  if (!playerId) return <div>Connecting...</div>;

  const myHand = state.myHand;

  // Joined after the deal (or the table was full): there is no seat for this
  // player until the next game. This used to say "Loading game..." forever.
  if (state.seats[playerId] === undefined) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          flex: 1,
          color: "#888",
        }}
      >
        Game in progress. You'll get a seat when the next game starts.
      </div>
    );
  }
  const isMyTurn = state.currentTurn === playerId;
  const playableTiles = isMyTurn ? getLegalTiles(myHand, state) : [];

  const playableIds = new Set(playableTiles.map((t) => t.id));
  const mustPass = isMyTurn && playableTiles.length === 0;

  const currentTurnName = state.currentTurn
    ? getDisplayName(state, state.currentTurn)
    : "";
  const currentTurnIsBot = state.currentTurn
    ? isBot(state, state.currentTurn)
    : false;

  const selectedTile = myHand.find((t) => t.id === selectedTileId);
  const selectedPlayability = selectedTile
    ? canPlayTile(selectedTile, state.boardEnds)
    : null;

  // If selected tile can only go on one end, auto-play
  const handleTileSelect = (tile: DominoTile) => {
    if (!isMyTurn || !playableIds.has(tile.id)) return;

    const playability = canPlayTile(tile, state.boardEnds);
    const canLeft = playability.left;
    const canRight = playability.right;

    // First tile or only one end: auto-play
    if (!state.boardEnds || (canLeft && !canRight)) {
      sendAction({
        type: "PLAY_TILE",
        payload: { tileId: tile.id, end: "left" },
      });
      setSelectedTileId(null);
      return;
    }
    if (!canLeft && canRight) {
      sendAction({
        type: "PLAY_TILE",
        payload: { tileId: tile.id, end: "right" },
      });
      setSelectedTileId(null);
      return;
    }

    // Both ends: show choice
    setSelectedTileId(tile.id);
  };

  const handlePlayEnd = (end: "left" | "right") => {
    if (!selectedTileId) return;
    sendAction({
      type: "PLAY_TILE",
      payload: { tileId: selectedTileId, end },
    });
    setSelectedTileId(null);
  };

  const handlePass = () => {
    sendAction({ type: "PASS" });
  };

  const myTeam = getTeam(state, playerId);

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        flex: 1,
        minHeight: 0,
        padding: "8px 10px",
        overflow: "hidden",
      }}
    >
      {/* Top bar: scores and turn */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "6px",
          fontSize: "0.8rem",
        }}
      >
        <div>
          <span style={{ color: "#f59e0b", fontWeight: "bold" }}>
            A: {state.scores.a}
          </span>
          <span style={{ margin: "0 8px", color: "#555" }}>|</span>
          <span style={{ color: "#3b82f6", fontWeight: "bold" }}>
            B: {state.scores.b}
          </span>
        </div>
        <div style={{ color: "#888" }}>
          Round {state.roundNumber} | You:{" "}
          <span
            style={{
              color: myTeam === "a" ? "#f59e0b" : "#3b82f6",
              fontWeight: "bold",
            }}
          >
            Team {myTeam?.toUpperCase()}
          </span>
        </div>
      </div>

      {/* Board ends indicator */}
      {state.boardEnds && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            gap: "20px",
            padding: "6px",
            backgroundColor: "#1a2a1a",
            borderRadius: "8px",
            marginBottom: "6px",
            fontSize: "0.75rem",
          }}
        >
          <div style={{ textAlign: "center" }}>
            <div style={{ color: "#888", marginBottom: "1px" }}>Left</div>
            <div
              style={{
                fontSize: "1.3rem",
                fontWeight: "bold",
                color: "#4ade80",
              }}
            >
              {state.boardEnds.left}
            </div>
          </div>
          <div style={{ color: "#555" }}>{state.board.length} tiles played</div>
          <div style={{ textAlign: "center" }}>
            <div style={{ color: "#888", marginBottom: "1px" }}>Right</div>
            <div
              style={{
                fontSize: "1.3rem",
                fontWeight: "bold",
                color: "#4ade80",
              }}
            >
              {state.boardEnds.right}
            </div>
          </div>
        </div>
      )}

      {/* Turn indicator */}
      <div
        style={{
          textAlign: "center",
          padding: "6px",
          marginBottom: "6px",
          backgroundColor: isMyTurn ? "#1a3a1a" : "#2a2a2a",
          borderRadius: "8px",
          border: isMyTurn ? "1px solid #22c55e" : "1px solid #333",
          fontSize: "0.85rem",
        }}
      >
        {isMyTurn ? (
          <span style={{ color: "#22c55e", fontWeight: "bold" }}>
            Your turn!
          </span>
        ) : (
          <span style={{ color: "#888" }}>
            Waiting for {currentTurnName}
            {currentTurnIsBot ? " (Bot)" : ""}...
          </span>
        )}
      </div>

      {/* End selection (when tile matches both ends) */}
      {selectedTileId && selectedPlayability && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            gap: "8px",
            marginBottom: "6px",
          }}
        >
          {selectedPlayability.left && (
            <button
              onClick={() => handlePlayEnd("left")}
              style={{
                padding: "8px 16px",
                backgroundColor: "#22c55e",
                color: "white",
                border: "none",
                borderRadius: "8px",
                fontWeight: "bold",
                cursor: "pointer",
                fontSize: "0.85rem",
              }}
            >
              Left ({state.boardEnds?.left})
            </button>
          )}
          {selectedPlayability.right && (
            <button
              onClick={() => handlePlayEnd("right")}
              style={{
                padding: "8px 16px",
                backgroundColor: "#3b82f6",
                color: "white",
                border: "none",
                borderRadius: "8px",
                fontWeight: "bold",
                cursor: "pointer",
                fontSize: "0.85rem",
              }}
            >
              Right ({state.boardEnds?.right})
            </button>
          )}
          <button
            onClick={() => setSelectedTileId(null)}
            style={{
              padding: "8px 12px",
              backgroundColor: "#444",
              color: "white",
              border: "none",
              borderRadius: "8px",
              cursor: "pointer",
              fontSize: "0.85rem",
            }}
          >
            Cancel
          </button>
        </div>
      )}

      {/* Pass button */}
      {mustPass && (
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            marginBottom: "6px",
          }}
        >
          <button
            onClick={handlePass}
            style={{
              padding: "10px 24px",
              backgroundColor: "#ef4444",
              color: "white",
              border: "none",
              borderRadius: "8px",
              fontWeight: "bold",
              cursor: "pointer",
              fontSize: "0.9rem",
            }}
          >
            Pass (No playable tiles)
          </button>
        </div>
      )}

      {/* My hand */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: "auto",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            color: "#888",
            fontSize: "0.75rem",
            marginBottom: "2px",
            textAlign: "center",
          }}
        >
          Your hand ({myHand.length} tiles, {calculatePipCount(myHand)} pips)
        </div>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: "4px",
            paddingBottom: "4px",
          }}
        >
          {myHand.map((tile) => (
            <TileView
              key={tile.id}
              tile={tile}
              selected={tile.id === selectedTileId}
              playable={isMyTurn && playableIds.has(tile.id)}
              onClick={() => handleTileSelect(tile)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Round End Screen ───────────────────────────────────────────────────────

function RoundEndScreen({
  state,
  sendAction,
}: {
  state: DominoClientView;
  sendAction: (action: GameAction) => void;
}) {
  const result = state.lastRoundResult;
  if (!result) return null;

  const handleNewRound = () => {
    sendAction({ type: "NEW_ROUND" });
  };

  const winnerName = result.winnerId
    ? getDisplayName(state, result.winnerId)
    : null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        flex: 1,
        padding: "20px",
      }}
    >
      <h2 style={{ fontSize: "1.3rem", marginBottom: "4px" }}>
        Round {state.roundNumber} Complete
      </h2>

      <div
        style={{
          fontSize: "1.1rem",
          marginBottom: "16px",
          color: result.reason === "domino" ? "#22c55e" : "#f59e0b",
        }}
      >
        {result.reason === "domino"
          ? `Domino! ${winnerName} went out!`
          : "Tranque! (Blocked)"}
      </div>

      <div
        style={{
          backgroundColor: "#2a2a2a",
          borderRadius: "12px",
          padding: "16px",
          marginBottom: "20px",
          width: "100%",
          maxWidth: "280px",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            marginBottom: "8px",
            fontSize: "0.9rem",
          }}
        >
          <span style={{ color: "#888" }}>
            {result.winner === null
              ? "Tied on pips"
              : `Team ${result.winner.toUpperCase()} wins round`}
          </span>
          <span style={{ color: "#22c55e", fontWeight: "bold" }}>
            +{result.pointsAwarded} pts
          </span>
        </div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: "0.85rem",
            color: "#888",
          }}
        >
          <span>
            Pips remaining: A={result.pipCounts.a} B={result.pipCounts.b}
          </span>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          gap: "32px",
          marginBottom: "24px",
          fontSize: "1.2rem",
        }}
      >
        <div style={{ textAlign: "center" }}>
          <div style={{ color: "#f59e0b", fontWeight: "bold" }}>Team A</div>
          <div style={{ fontSize: "2rem", fontWeight: "bold" }}>
            {state.scores.a}
          </div>
        </div>
        <div style={{ textAlign: "center" }}>
          <div style={{ color: "#3b82f6", fontWeight: "bold" }}>Team B</div>
          <div style={{ fontSize: "2rem", fontWeight: "bold" }}>
            {state.scores.b}
          </div>
        </div>
      </div>

      <button
        onClick={handleNewRound}
        style={{
          padding: "14px 40px",
          backgroundColor: "#22c55e",
          color: "white",
          border: "none",
          borderRadius: "12px",
          fontSize: "1.1rem",
          fontWeight: "bold",
          cursor: "pointer",
        }}
      >
        Next Round
      </button>
    </div>
  );
}

// ─── Game Over Screen ───────────────────────────────────────────────────────

function GameOverScreen({
  state,
  sendAction,
}: {
  state: DominoClientView;
  sendAction: (action: GameAction) => void;
}) {
  const winner = state.scores.a >= state.targetScore ? "a" : "b";

  const handleReset = () => {
    sendAction({ type: "RESET_GAME" });
  };

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        flex: 1,
        padding: "20px",
      }}
    >
      <h1 style={{ fontSize: "1.8rem", marginBottom: "8px" }}>Game Over!</h1>
      <div
        style={{
          fontSize: "1.3rem",
          color: winner === "a" ? "#f59e0b" : "#3b82f6",
          fontWeight: "bold",
          marginBottom: "24px",
        }}
      >
        Team {winner.toUpperCase()} Wins!
      </div>

      <div style={{ display: "flex", gap: "32px", marginBottom: "32px" }}>
        <div style={{ textAlign: "center" }}>
          <div style={{ color: "#f59e0b", fontWeight: "bold" }}>Team A</div>
          <div style={{ fontSize: "2.5rem", fontWeight: "bold" }}>
            {state.scores.a}
          </div>
        </div>
        <div style={{ textAlign: "center" }}>
          <div style={{ color: "#3b82f6", fontWeight: "bold" }}>Team B</div>
          <div style={{ fontSize: "2.5rem", fontWeight: "bold" }}>
            {state.scores.b}
          </div>
        </div>
      </div>

      <div style={{ color: "#888", marginBottom: "24px" }}>
        {state.roundNumber} rounds played
      </div>

      <button
        onClick={handleReset}
        style={{
          padding: "14px 40px",
          backgroundColor: "#3b82f6",
          color: "white",
          border: "none",
          borderRadius: "12px",
          fontSize: "1.1rem",
          fontWeight: "bold",
          cursor: "pointer",
        }}
      >
        New Game
      </button>
    </div>
  );
}

// ─── Main App ───────────────────────────────────────────────────────────────

export default function App() {
  const { roomId, setRoomId } = useRelayRoom();
  const transport = useMemo(
    () => createAutoTransport({ relayUrl: RELAY_URL, roomId }),
    [roomId],
  );

  // The client is only mounted once there is something to connect to. A hosted
  // controller with no room has no LAN host to fall back to, and retrying one
  // that cannot exist would overwrite the status shown here.
  if (transport.kind === "none") return <JoinScreen onJoin={setRoomId} />;

  return (
    <Controller
      key={transport.connectionKey}
      transport={transport}
      onRejoin={setRoomId}
    />
  );
}

function Controller({
  transport,
  onRejoin,
}: {
  readonly transport: Exclude<AutoTransport, { kind: "none" }>;
  readonly onRejoin: (code: string) => void;
}) {
  // No reducer: the host projects state per player, so this client holds a
  // view rather than the whole game and cannot reduce over it. It renders what
  // the host sends — which is the point, since other players' tiles are never
  // delivered here.
  // Opening the game in a second tab hands it this player's session; this tab
  // stops receiving state, and finds out when the host refuses its next
  // action. Joining again (reconnect) takes the session back.
  const [takenOver, setTakenOver] = useState(false);
  // The host refused this player (a game already running, a full table) or
  // removed them. Shown instead of the game until they choose to try again.
  const [refusal, setRefusal] = useState<string | null>(null);
  const disconnectRef = useRef<() => void>(() => {});

  const client = useGameClient<DominoClientView, GameAction>({
    initialState: emptyClientView,
    debug: SHOW_DEBUG,
    createTransport: transport.createTransport,
    connectionKey: transport.connectionKey,
    onConnect: () => setTakenOver(false),
    onError: (error) => {
      if (error.code === "NOT_JOINED") setTakenOver(true);
      const message = describeJoinRefusal(error);
      if (message) {
        setRefusal(message);
        // Without this the client would reconnect and knock on the same door
        // (or, after a kick, quietly rejoin).
        disconnectRef.current();
      }
    },
  });
  const { state, status, playerId, disconnectReason, reconnect } = client;
  disconnectRef.current = client.disconnect;

  const debugPanel = useDebugPanel({ ...client, enabled: SHOW_DEBUG });
  const sendAction = (action: GameAction) => {
    if (SHOW_DEBUG) debugPanel.logAction(action);
    client.sendAction(action);
  };

  if (refusal) {
    return (
      <div style={styles.fullScreen}>
        <h1 style={{ marginBottom: "1rem", fontSize: "1.5rem" }}>Domino</h1>
        <div role="alert" style={{ fontSize: "0.9rem", color: "#fca5a5" }}>
          {refusal}
        </div>
        <button
          onClick={() => {
            setRefusal(null);
            reconnect();
          }}
          style={styles.retryButton}
        >
          Try again
        </button>
      </div>
    );
  }

  // A terminal relay failure (wrong or expired code, full room) returns to the
  // code entry screen so the player can fix or re-enter it. Submitting the same
  // code again calls reconnect(), because connectionKey wouldn't change.
  if (transport.kind === "relay") {
    const joinError = describeRelayError(disconnectReason);
    if (joinError) {
      const handleRejoin = (code: string) => {
        if (normalizeRoomCode(code) === transport.roomId) {
          reconnect();
        } else {
          onRejoin(code);
        }
      };
      return <JoinScreen onJoin={handleRejoin} error={joinError} />;
    }
  } else if (disconnectReason === "ROOM_FULL") {
    // TV/LAN host refused the join because the game reached maxPlayers.
    return (
      <div style={styles.fullScreen}>
        <h1 style={{ marginBottom: "1rem", fontSize: "1.5rem" }}>Domino</h1>
        <div style={{ fontSize: "0.9rem", color: "#fca5a5" }}>
          This game is full.
        </div>
        <button onClick={reconnect} style={styles.retryButton}>
          Try again
        </button>
      </div>
    );
  }

  // Never joined (or the host forgot us): nothing to show but the connection.
  if (!playerId) {
    return (
      <div style={styles.fullScreen}>
        <h1 style={{ marginBottom: "1rem", fontSize: "1.5rem" }}>Domino</h1>
        <div style={{ fontSize: "0.9rem", color: "#f59e0b" }}>
          {status === "connecting" ? "Connecting..." : "Can't reach the game"}
        </div>
        {status !== "connecting" && (
          <button onClick={reconnect} style={styles.retryButton}>
            Try again
          </button>
        )}
      </div>
    );
  }

  // A dropped connection keeps the game on screen: the player's seat and hand
  // are held for them, and a blank "Connecting..." page mid-round reads as
  // "the game crashed". Taps are paused until the host is back.
  const offline = status !== "connected";
  const paused = offline || takenOver;

  return (
    <div
      style={{
        height: "100dvh",
        backgroundColor: "#1a1a1a",
        color: "white",
        fontFamily: "system-ui, sans-serif",
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      {SHOW_DEBUG && (
        <DebugOverlay data={debugPanel} defaultCollapsed position="top-right" />
      )}
      {takenOver && !offline && (
        <div role="status" style={styles.offlineBanner}>
          <span>This game is open in another tab.</span>
          <button onClick={reconnect} style={styles.bannerButton}>
            Play here
          </button>
        </div>
      )}
      {offline && (
        <div role="status" style={styles.offlineBanner}>
          <span>Connection lost. Reconnecting...</span>
          <button onClick={reconnect} style={styles.bannerButton}>
            Retry now
          </button>
        </div>
      )}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          opacity: paused ? 0.5 : 1,
          pointerEvents: paused ? "none" : "auto",
        }}
      >
        {state.phase === "lobby" && (
          <LobbyScreen
            state={state}
            playerId={playerId}
            sendAction={sendAction}
          />
        )}
        {state.phase === "playing" && (
          <PlayingScreen
            state={state}
            playerId={playerId}
            sendAction={sendAction}
          />
        )}
        {state.phase === "round_end" && (
          <RoundEndScreen state={state} sendAction={sendAction} />
        )}
        {state.phase === "game_over" && (
          <GameOverScreen state={state} sendAction={sendAction} />
        )}
      </div>
    </div>
  );
}

const styles = {
  fullScreen: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    height: "100dvh",
    backgroundColor: "#1a1a1a",
    color: "white",
    fontFamily: "system-ui, sans-serif",
  },
  retryButton: {
    marginTop: "16px",
    padding: "10px 24px",
    backgroundColor: "#3b82f6",
    color: "white",
    border: "none",
    borderRadius: "8px",
    fontWeight: "bold",
    cursor: "pointer",
  },
  offlineBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    padding: "8px 12px",
    backgroundColor: "#7c2d12",
    color: "#fed7aa",
    fontSize: "0.85rem",
    flexShrink: 0,
  },
  bannerButton: {
    padding: "4px 10px",
    backgroundColor: "#fed7aa",
    color: "#7c2d12",
    border: "none",
    borderRadius: "6px",
    fontWeight: "bold",
    cursor: "pointer",
  },
} satisfies Record<string, React.CSSProperties>;
