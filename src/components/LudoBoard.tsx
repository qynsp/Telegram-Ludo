import React, { useEffect, useMemo, useState } from 'react';
import {
  Flag,
  Star,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  Clock,
  Trophy,
  ArrowLeft,
} from 'lucide-react';
import {
  formatEtb,
  getTokenBoardCoord,
  HOME_COLUMN_COORDS,
  OUTER_TRACK_COORDS,
  SAFE_TRACK_INDICES,
  type LudoColor,
  type LudoGameState,
  type PlayerTokensState,
} from '../shared/ludo.ts';
import {
  isSoundMuted,
  playCaptureSound,
  playDiceSound,
  playMoveSound,
  playWinSound,
  setSoundMuted,
} from '../lib/sound.ts';

interface LudoBoardProps {
  state: LudoGameState;
  currentUserId: number;
  socketConnected: boolean;
  onRollDice: () => void;
  onMoveToken: (tokenIndex: number) => void;
  onResign: () => void;
  onExitCompleted: () => void;
}

const COLOR_STYLES: Record<
  LudoColor,
  {
    bg: string;
    light: string;
    border: string;
    ring: string;
    text: string;
    hex: string;
    label: string;
  }
> = {
  red: {
    bg: 'bg-rose-600',
    light: 'bg-rose-500/20',
    border: 'border-rose-500',
    ring: 'ring-rose-400',
    text: 'text-rose-400',
    hex: '#E11D48',
    label: 'Red',
  },
  green: {
    bg: 'bg-emerald-600',
    light: 'bg-emerald-500/20',
    border: 'border-emerald-500',
    ring: 'ring-emerald-400',
    text: 'text-emerald-400',
    hex: '#059669',
    label: 'Green',
  },
  yellow: {
    bg: 'bg-amber-500',
    light: 'bg-amber-500/20',
    border: 'border-amber-400',
    ring: 'ring-amber-300',
    text: 'text-amber-400',
    hex: '#D97706',
    label: 'Yellow',
  },
  blue: {
    bg: 'bg-sky-600',
    light: 'bg-sky-500/20',
    border: 'border-sky-500',
    ring: 'ring-sky-400',
    text: 'text-sky-400',
    hex: '#0284C7',
    label: 'Blue',
  },
};

function DiceFace({ value, rolling }: { value: number | null; rolling: boolean }) {
  const pips: Record<number, number[]> = {
    1: [4],
    2: [0, 8],
    3: [0, 4, 8],
    4: [0, 2, 6, 8],
    5: [0, 2, 4, 6, 8],
    6: [0, 2, 3, 5, 6, 8],
  };

  const active = value ? pips[value] ?? [] : [];

  return (
    <div
      className={`w-12 h-12 rounded-xl bg-slate-100 border-2 border-amber-400/80 shadow-lg p-1.5 grid grid-cols-3 grid-rows-3 gap-0.5 place-items-center ${
        rolling ? 'animate-dice-tumble' : ''
      }`}
    >
      {Array.from({ length: 9 }).map((_, idx) => (
        <span
          key={idx}
          className={`w-2 h-2 rounded-full transition-opacity duration-150 ${
            active.includes(idx) ? 'bg-slate-900 opacity-100' : 'opacity-0'
          }`}
        />
      ))}
    </div>
  );
}

export const LudoBoard: React.FC<LudoBoardProps> = ({
  state,
  currentUserId,
  socketConnected,
  onRollDice,
  onMoveToken,
  onResign,
  onExitCompleted,
}) => {
  const [muted, setMuted] = useState(() => isSoundMuted());
  const [diceAnim, setDiceAnim] = useState(false);
  const [turnSecondsLeft, setTurnSecondsLeft] = useState<number>(30);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [confirmResign, setConfirmResign] = useState(false);
  const [crestError, setCrestError] = useState(false);

  const isMyTurn = state.currentTurnUserId === currentUserId && state.phase !== 'completed';
  const activePlayer = state.players[state.currentTurnIndex];

  useEffect(() => {
    const startMs = Date.now();
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - startMs) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [state.matchId]);

  useEffect(() => {
    const tick = () => {
      if (!state.turnDeadlineAt || state.phase === 'completed') {
        setTurnSecondsLeft(0);
        return;
      }
      const diff = Math.max(0, Math.ceil((new Date(state.turnDeadlineAt).getTime() - Date.now()) / 1000));
      setTurnSecondsLeft(diff);
    };
    tick();
    const id = setInterval(tick, 500);
    return () => clearInterval(id);
  }, [state.turnDeadlineAt, state.phase]);

  useEffect(() => {
    if (state.lastDice !== null) {
      setDiceAnim(true);
      playDiceSound();
      const t = setTimeout(() => setDiceAnim(false), 300);
      return () => clearTimeout(t);
    }
  }, [state.turnNumber, state.lastDice, state.phase]);

  useEffect(() => {
    if (state.lastActionSummary?.includes('captured')) {
      playCaptureSound();
    } else if (state.phase === 'completed') {
      playWinSound();
    } else if (state.phase === 'waiting_roll' && state.turnNumber > 1) {
      playMoveSound();
    }
  }, [state.lastActionSummary, state.phase, state.turnNumber]);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setSoundMuted(next);
  };

  // Build static cell classification map for the 15x15 Ludo grid
  const boardCellMeta = useMemo(() => {
    const trackMap = new Map<string, number>();
    OUTER_TRACK_COORDS.forEach((c, idx) => {
      trackMap.set(`${c.row},${c.col}`, idx);
    });

    const homeColMap = new Map<string, LudoColor>();
    (['red', 'green', 'yellow', 'blue'] as LudoColor[]).forEach((color) => {
      HOME_COLUMN_COORDS[color].forEach((c) => {
        homeColMap.set(`${c.row},${c.col}`, color);
      });
    });

    return { trackMap, homeColMap };
  }, []);

  // Group tokens that land on identical visual coordinates so we can fan them slightly
  const positionedTokens = useMemo(() => {
    interface RenderedToken {
      player: PlayerTokensState;
      tokenIndex: number;
      progress: number;
      row: number;
      col: number;
      isValid: boolean;
      offsetX: number;
      offsetY: number;
      scale: number;
    }

    const raw: Array<Omit<RenderedToken, 'offsetX' | 'offsetY' | 'scale'>> = [];
    const coordGroups = new Map<string, number>();

    state.players.forEach((player) => {
      player.tokens.forEach((progress, tokenIndex) => {
        const coord = getTokenBoardCoord(player.color, tokenIndex, progress);
        const key = `${coord.row.toFixed(1)},${coord.col.toFixed(1)}`;
        coordGroups.set(key, (coordGroups.get(key) ?? 0) + 1);
        const isValid =
          isMyTurn &&
          player.userId === currentUserId &&
          state.phase === 'waiting_move' &&
          state.validTokenIndices.includes(tokenIndex);

        raw.push({
          player,
          tokenIndex,
          progress,
          row: coord.row,
          col: coord.col,
          isValid,
        });
      });
    });

    const seenInGroup = new Map<string, number>();
    const offsets = [
      [-0.14, -0.14],
      [0.14, -0.14],
      [-0.14, 0.14],
      [0.14, 0.14],
      [0, -0.18],
      [0, 0.18],
    ];

    return raw.map((item) => {
      const key = `${item.row.toFixed(1)},${item.col.toFixed(1)}`;
      const count = coordGroups.get(key) ?? 1;
      const idxInGroup = seenInGroup.get(key) ?? 0;
      seenInGroup.set(key, idxInGroup + 1);

      if (count === 1 || item.progress === -1) {
        return { ...item, offsetX: 0, offsetY: 0, scale: 1 };
      }
      const pair = offsets[idxInGroup % offsets.length];
      return { ...item, offsetX: pair[0], offsetY: pair[1], scale: 0.84 };
    });
  }, [state.players, state.phase, state.validTokenIndices, isMyTurn, currentUserId]);

  const winner = state.winnerUserId
    ? state.players.find((p) => p.userId === state.winnerUserId) ?? null
    : null;

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="min-h-screen bg-[#0B1117] text-slate-100 flex flex-col">
      {/* Compact Game Top HUD */}
      <header className="px-4 py-2.5 border-b border-slate-800/80 bg-[#111822] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="font-mono text-xs text-slate-300 truncate">
            {state.matchCode}
          </div>
          <span className="text-slate-600" aria-hidden="true">·</span>
          <div className="font-mono text-xs text-amber-400 whitespace-nowrap">
            Prize {formatEtb(state.prizePoolCents)} ETB
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-mono text-slate-400">
            <Clock className="w-3.5 h-3.5" />
            <span>{formatTimer(elapsedSeconds)}</span>
          </div>
          <div
            className={`flex items-center gap-1 text-xs px-2 py-1 rounded-md border ${
              socketConnected
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-400'
            }`}
          >
            {socketConnected ? <Wifi className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{socketConnected ? 'Live' : 'Reconnecting'}</span>
          </div>
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute game audio' : 'Mute game audio'}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900/70 text-slate-300 hover:text-white transition-colors"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>
          {state.phase !== 'completed' && (
            <button
              type="button"
              onClick={() => setConfirmResign(true)}
              aria-label="Resign match"
              className="min-h-[40px] px-3 flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 text-rose-300 text-xs font-medium hover:bg-rose-500/20 transition-colors whitespace-nowrap"
            >
              <Flag className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Resign</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Arena Grid */}
      <main className="flex-1 w-full max-w-6xl mx-auto p-3 sm:p-5 grid grid-cols-1 lg:grid-cols-[1fr_340px] gap-4 items-start">
        {/* Left: Authentic 15x15 Ludo Board */}
        <div className="w-full max-w-[560px] mx-auto">
          <div className="relative aspect-square w-full rounded-2xl overflow-hidden border-2 border-slate-700/80 bg-[#151E29] shadow-2xl select-none">
            {/* 15x15 Grid Cells */}
            <div className="grid grid-cols-15 grid-rows-15 w-full h-full">
              {Array.from({ length: 225 }).map((_, idx) => {
                const row = Math.floor(idx / 15);
                const col = idx % 15;

                // Corner Yards
                const inRedYard = row < 6 && col < 6;
                const inGreenYard = row < 6 && col > 8;
                const inBlueYard = row > 8 && col < 6;
                const inYellowYard = row > 8 && col > 8;
                const inCenter = row >= 6 && row <= 8 && col >= 6 && col <= 8;

                if (inRedYard || inGreenYard || inBlueYard || inYellowYard || inCenter) {
                  return <div key={idx} className="border-[0.5px] border-transparent" />;
                }

                const key = `${row},${col}`;
                const trackIdx = boardCellMeta.trackMap.get(key);
                const homeColor = boardCellMeta.homeColMap.get(key);

                let cellBg = 'bg-[#F3F4F6]';
                let isStartSquare: LudoColor | null = null;
                if (trackIdx === 0) {
                  cellBg = 'bg-rose-500';
                  isStartSquare = 'red';
                } else if (trackIdx === 13) {
                  cellBg = 'bg-emerald-500';
                  isStartSquare = 'green';
                } else if (trackIdx === 26) {
                  cellBg = 'bg-amber-400';
                  isStartSquare = 'yellow';
                } else if (trackIdx === 39) {
                  cellBg = 'bg-sky-500';
                  isStartSquare = 'blue';
                } else if (homeColor === 'red') {
                  cellBg = 'bg-rose-500/85';
                } else if (homeColor === 'green') {
                  cellBg = 'bg-emerald-500/85';
                } else if (homeColor === 'yellow') {
                  cellBg = 'bg-amber-400/90';
                } else if (homeColor === 'blue') {
                  cellBg = 'bg-sky-500/85';
                }

                const isSafeStar =
                  trackIdx !== undefined && SAFE_TRACK_INDICES.has(trackIdx) && !isStartSquare;

                return (
                  <div
                    key={idx}
                    className={`${cellBg} border-[0.5px] border-slate-400/50 flex items-center justify-center relative`}
                  >
                    {isSafeStar && (
                      <Star className="w-3.5 h-3.5 text-slate-600/80 fill-slate-500/30" />
                    )}
                    {isStartSquare && (
                      <Star className="w-3.5 h-3.5 text-white/95 fill-white/30" />
                    )}
                  </div>
                );
              })}
            </div>

            {/* 4 Corner Yard Overlays */}
            {[
              { color: 'red' as LudoColor, pos: 'top-0 left-0', bg: 'bg-rose-600', ring: 'border-rose-300' },
              { color: 'green' as LudoColor, pos: 'top-0 right-0', bg: 'bg-emerald-600', ring: 'border-emerald-300' },
              { color: 'blue' as LudoColor, pos: 'bottom-0 left-0', bg: 'bg-sky-600', ring: 'border-sky-300' },
              { color: 'yellow' as LudoColor, pos: 'bottom-0 right-0', bg: 'bg-amber-500', ring: 'border-amber-200' },
            ].map((yard) => {
              const yardPlayer = state.players.find((p) => p.color === yard.color);
              const isTurnOwner = yardPlayer?.userId === state.currentTurnUserId && state.phase !== 'completed';
              return (
                <div
                  key={yard.color}
                  className={`absolute ${yard.pos} w-[40%] h-[40%] ${yard.bg} p-[6.5%] border border-slate-900/30 transition-opacity ${
                    yardPlayer ? 'opacity-100' : 'opacity-45'
                  }`}
                >
                  <div
                    className={`w-full h-full rounded-2xl bg-slate-950/90 border-2 ${
                      isTurnOwner ? 'border-white shadow-[0_0_18px_rgba(255,255,255,0.4)]' : 'border-slate-800'
                    } grid grid-cols-2 grid-rows-2 place-items-center p-2`}
                  >
                    {[0, 1, 2, 3].map((slot) => (
                      <div
                        key={slot}
                        className={`w-[62%] h-[62%] rounded-full border-2 ${yard.ring} bg-slate-900/80`}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

            {/* Center Home Goal SVG (4 triangles) */}
            <div className="absolute top-[40%] left-[40%] w-[20%] h-[20%] border border-slate-700 bg-slate-900">
              <svg viewBox="0 0 100 100" className="w-full h-full">
                <polygon points="0,0 50,50 0,100" fill="#E11D48" />
                <polygon points="0,0 100,0 50,50" fill="#059669" />
                <polygon points="100,0 100,100 50,50" fill="#D97706" />
                <polygon points="0,100 100,100 50,50" fill="#0284C7" />
                <circle cx="50" cy="50" r="14" fill="#0F172A" stroke="#F8FAFC" strokeWidth="2.5" />
              </svg>
            </div>

            {/* Interactive Token Layer */}
            {positionedTokens.map((item) => {
              const style = COLOR_STYLES[item.player.color];
              const topPct = ((item.row + 0.5 + item.offsetY) / 15) * 100;
              const leftPct = ((item.col + 0.5 + item.offsetX) / 15) * 100;

              return (
                <button
                  key={`${item.player.color}-${item.tokenIndex}`}
                  type="button"
                  disabled={!item.isValid}
                  onClick={() => item.isValid && onMoveToken(item.tokenIndex)}
                  aria-label={`${style.label} token ${item.tokenIndex + 1}`}
                  style={{
                    top: `${topPct}%`,
                    left: `${leftPct}%`,
                    transform: `translate(-50%, -50%) scale(${item.isValid ? 1.18 : item.scale})`,
                  }}
                  className={`absolute w-[6.2%] h-[6.2%] min-w-[20px] min-h-[20px] rounded-full transition-all duration-200 ease-out flex items-center justify-center ${
                    item.isValid ? 'z-30 cursor-pointer' : 'z-20 cursor-default'
                  }`}
                >
                  <span
                    className={`w-full h-full rounded-full ${style.bg} border-2 ${
                      item.isValid
                        ? 'border-white ring-4 ring-amber-300/80 shadow-lg'
                        : 'border-white/90 shadow-md'
                    } flex items-center justify-center text-[9px] font-bold text-white`}
                  >
                    {item.progress === 56 ? '★' : item.tokenIndex + 1}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Action Feedback Strip */}
          <div className="mt-3 px-4 py-2.5 rounded-xl bg-[#131C26] border border-slate-800/80 text-xs sm:text-sm text-slate-300 flex items-center justify-between gap-3">
            <span className="truncate">{state.lastActionSummary || 'Match in progress'}</span>
            {state.phase !== 'completed' && (
              <span
                className={`font-mono text-xs whitespace-nowrap shrink-0 ${
                  turnSecondsLeft <= 7 ? 'text-rose-400 font-semibold' : 'text-slate-400'
                }`}
              >
                {turnSecondsLeft}s
              </span>
            )}
          </div>
        </div>

        {/* Right: Dice Controls & Player Roster */}
        <div className="space-y-3">
          {/* Dice & Turn Control Panel */}
          <div className="rounded-2xl bg-[#131C26] border border-slate-800/80 p-4">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="text-xs text-slate-400">
                  Turn #{state.turnNumber}
                </div>
                <div className="text-base font-semibold text-white truncate mt-0.5">
                  {state.phase === 'completed'
                    ? `${winner?.firstName ?? 'Winner'} Wins`
                    : isMyTurn
                    ? 'Your Turn'
                    : `${activePlayer?.firstName ?? 'Opponent'}'s Turn`}
                </div>
                <div className="text-xs text-slate-400 mt-0.5">
                  {state.phase === 'completed'
                    ? 'Match settled'
                    : state.phase === 'waiting_roll'
                    ? isMyTurn
                      ? 'Tap Roll Dice'
                      : 'Waiting for dice roll'
                    : isMyTurn
                    ? 'Tap a highlighted token'
                    : 'Selecting token'}
                </div>
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <DiceFace value={state.lastDice} rolling={diceAnim} />
                <button
                  type="button"
                  disabled={!isMyTurn || state.phase !== 'waiting_roll'}
                  onClick={onRollDice}
                  className={`min-h-[48px] px-4 rounded-xl font-semibold text-sm transition-all whitespace-nowrap ${
                    isMyTurn && state.phase === 'waiting_roll'
                      ? 'bg-amber-500 text-slate-950 hover:bg-amber-400 active:scale-[0.98] shadow-lg shadow-amber-500/20'
                      : 'bg-slate-800 text-slate-500 cursor-not-allowed'
                  }`}
                >
                  Roll Dice
                </button>
              </div>
            </div>
          </div>

          {/* Player Seats Roster */}
          <div className="rounded-2xl bg-[#131C26] border border-slate-800/80 divide-y divide-slate-800/70">
            {state.players.map((p) => {
              const style = COLOR_STYLES[p.color];
              const isActiveTurn = p.userId === state.currentTurnUserId && state.phase !== 'completed';
              const finishedCount = p.tokens.filter((t) => t === 56).length;
              const remainingCount = 4 - finishedCount;

              return (
                <div
                  key={p.userId}
                  className={`px-4 py-3 flex items-center justify-between gap-3 ${
                    isActiveTurn ? 'bg-slate-800/40' : ''
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-9 h-9 rounded-full ${style.bg} flex items-center justify-center text-white font-semibold text-sm shrink-0 border-2 ${
                        isActiveTurn ? 'border-white' : 'border-transparent'
                      }`}
                    >
                      {p.firstName.slice(0, 1).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-white truncate">
                        {p.firstName} {p.userId === currentUserId ? '(You)' : ''}
                      </div>
                      <div className="text-xs text-slate-400 flex items-center gap-1.5">
                        <span className={style.text}>{style.label}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {p.forfeited
                            ? 'Forfeited'
                            : p.isConnected
                            ? 'Online'
                            : 'Disconnected'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="text-right shrink-0">
                    <div className="font-mono text-xs text-slate-200">
                      {remainingCount} left
                    </div>
                    <div className="flex items-center justify-end gap-1 mt-1">
                      {p.tokens.map((pos, idx) => (
                        <span
                          key={idx}
                          className={`w-2 h-2 rounded-full ${
                            pos === 56
                              ? 'bg-emerald-400'
                              : pos >= 0
                              ? style.bg
                              : 'bg-slate-700'
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </main>

      {/* Resign Confirmation Modal */}
      {confirmResign && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-2xl bg-[#131C26] border border-slate-700 p-5 space-y-4">
            <h3 className="text-lg font-semibold text-white">Forfeit Match?</h3>
            <p className="text-sm text-slate-300">
              Resigning awards the match and prize pool to your opponent immediately.
            </p>
            <div className="flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setConfirmResign(false)}
                className="min-h-[44px] px-4 rounded-xl border border-slate-700 text-sm text-slate-300 hover:bg-slate-800"
              >
                Continue Playing
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmResign(false);
                  onResign();
                }}
                className="min-h-[44px] px-4 rounded-xl bg-rose-600 text-sm font-medium text-white hover:bg-rose-500"
              >
                Confirm Forfeit
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Match Result Overlay */}
      {state.phase === 'completed' && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-3xl bg-[#131C26] border border-slate-700 p-6 text-center space-y-4 shadow-2xl">
            <div className="w-24 h-24 mx-auto rounded-2xl overflow-hidden border border-amber-500/40 bg-slate-900 flex items-center justify-center">
              {!crestError ? (
                <img
                  src="/src/assets/images/ludo_winner_crest_1797319085718.jpg"
                  alt="Match victory crest"
                  referrerPolicy="no-referrer"
                  onError={() => setCrestError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Trophy className="w-10 h-10 text-amber-400" />
              )}
            </div>

            <div>
              <div className="text-xs font-mono text-amber-400">
                Match {state.matchCode} Completed
              </div>
              <h2 className="text-2xl font-bold text-white mt-1">
                {winner?.userId === currentUserId ? 'Victory!' : `${winner?.firstName ?? 'Opponent'} Won`}
              </h2>
              <p className="text-sm text-slate-400 mt-1">{state.lastActionSummary}</p>
            </div>

            <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4 grid grid-cols-2 gap-3 text-left">
              <div>
                <div className="text-xs text-slate-400">Prize Awarded</div>
                <div className="font-mono text-base font-semibold text-emerald-400 mt-0.5">
                  {formatEtb(state.prizePoolCents)} ETB
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-400">Platform Commission</div>
                <div className="font-mono text-base font-semibold text-slate-200 mt-0.5">
                  {formatEtb(state.commissionCents)} ETB
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onExitCompleted}
              className="w-full min-h-[48px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 transition-colors flex items-center justify-center gap-2"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Return to Arena Lobby</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
