import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  Home,
  Gamepad2,
  Wallet as WalletIcon,
  History,
  User,
  Copy,
  Check,
  Users,
  Swords,
  Plus,
  LogIn,
  Upload,
  ShieldAlert,
  Trophy,
  Loader2,
  LogOut,
  Settings,
} from 'lucide-react';
import { apiRequest, getPlayerToken, setPlayerToken } from '../lib/api.ts';
import { formatEtb, type LudoGameState } from '../shared/ludo.ts';
import type {
  DepositRecord,
  GameSettingsData,
  MatchSummary,
  PaymentSettingsPublic,
  PlayerProfile,
  PrivateRoomView,
  WalletData,
  WalletTransaction,
  WithdrawalRecord,
} from '../types/app.ts';
import { LudoBoard } from './LudoBoard.tsx';

type NavTab = 'home' | 'play' | 'wallet' | 'history' | 'profile';

declare global {
  interface Window {
    Telegram?: {
      WebApp?: {
        initData?: string;
        initDataUnsafe?: {
          start_param?: string;
        };
        ready: () => void;
        expand: () => void;
        setHeaderColor?: (color: string) => void;
        setBackgroundColor?: (color: string) => void;
      };
    };
  }
}

interface MeResponse {
  user: PlayerProfile;
  wallet: WalletData;
  activeMatchId: number | null;
  activeRoomCode: string | null;
  matchmakingTicket: { maxPlayers: number; entryFeeCents: number; status: string } | null;
  paymentSettings: PaymentSettingsPublic;
  gameSettings: GameSettingsData;
}

export const PlayerApp: React.FC<{ onNavigateAdmin: () => void }> = ({ onNavigateAdmin }) => {
  const [bootLoading, setBootLoading] = useState(true);
  const [authError, setAuthError] = useState<string | null>(null);
  const [previewAllowed, setPreviewAllowed] = useState(false);
  const [botUsername, setBotUsername] = useState<string | null>(null);

  const [user, setUser] = useState<PlayerProfile | null>(null);
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [paySettings, setPaySettings] = useState<PaymentSettingsPublic | null>(null);
  const [gameSettings, setGameSettings] = useState<GameSettingsData | null>(null);

  const [tab, setTab] = useState<NavTab>('home');
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Home & History data
  const [recentMatches, setRecentMatches] = useState<MatchSummary[]>([]);
  const [leaderboard, setLeaderboard] = useState<
    Array<{
      id: number;
      username: string | null;
      firstName: string;
      photoUrl: string | null;
      gamesPlayed: number;
      gamesWon: number;
    }>
  >([]);
  const [fullHistory, setFullHistory] = useState<MatchSummary[]>([]);

  // Play & Matchmaking & Rooms
  const [playMode, setPlayMode] = useState<'quick' | 'private'>('quick');
  const [selectedPlayers, setSelectedPlayers] = useState<2 | 4>(2);
  const [selectedTierCents, setSelectedTierCents] = useState<number>(1000);
  const [searchingState, setSearchingState] = useState<{
    queuedCount: number;
    needed: number;
  } | null>(null);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [activeRoom, setActiveRoom] = useState<PrivateRoomView | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  // Active Match & Socket
  const [activeMatchState, setActiveMatchState] = useState<LudoGameState | null>(null);
  const [socketConnected, setSocketConnected] = useState(false);
  const socketRef = useRef<Socket | null>(null);

  // Wallet states
  const [walletSubTab, setWalletSubTab] = useState<'deposit' | 'withdraw' | 'ledger'>('deposit');
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [depositsList, setDepositsList] = useState<DepositRecord[]>([]);
  const [withdrawalsList, setWithdrawalsList] = useState<WithdrawalRecord[]>([]);

  const [depMethod, setDepMethod] = useState<'telebirr' | 'cbe_birr' | 'voucher'>('telebirr');
  const [depAmountEtb, setDepAmountEtb] = useState('100');
  const [depTxRef, setDepTxRef] = useState('');
  const [depVoucher, setDepVoucher] = useState('');
  const [depPhone, setDepPhone] = useState('');
  const [depScreenshot, setDepScreenshot] = useState<string>('');
  const [depSubmitting, setDepSubmitting] = useState(false);

  const [wdrMethod, setWdrMethod] = useState<'telebirr' | 'cbe_birr'>('telebirr');
  const [wdrAmountEtb, setWdrAmountEtb] = useState('100');
  const [wdrAccNumber, setWdrAccNumber] = useState('');
  const [wdrAccName, setWdrAccName] = useState('');
  const [wdrSubmitting, setWdrSubmitting] = useState(false);

  const [emblemError, setEmblemError] = useState(false);

  const notifyError = (msg: string) => {
    setBannerSuccess(null);
    setBannerError(msg);
  };

  const notifySuccess = (msg: string) => {
    setBannerError(null);
    setBannerSuccess(msg);
  };

  const refreshMe = useCallback(async () => {
    const data = await apiRequest<MeResponse>('/api/me');
    setUser(data.user);
    setWallet(data.wallet);
    setPaySettings(data.paymentSettings);
    setGameSettings(data.gameSettings);

    if (data.gameSettings.entryTiersJson.length > 0) {
      setSelectedTierCents((prev) =>
        data.gameSettings.entryTiersJson.includes(prev)
          ? prev
          : data.gameSettings.entryTiersJson[0]
      );
    }

    if (data.matchmakingTicket) {
      setSearchingState({
        queuedCount: 1,
        needed: data.matchmakingTicket.maxPlayers,
      });
    }

    if (data.activeRoomCode) {
      const roomRes = await apiRequest<{ room: PrivateRoomView }>(`/api/rooms/${data.activeRoomCode}`);
      setActiveRoom(roomRes.room);
      socketRef.current?.emit('room:subscribe', roomRes.room.roomCode);
    }

    if (data.activeMatchId) {
      const matchRes = await apiRequest<{ state: LudoGameState }>(`/api/matches/${data.activeMatchId}`);
      setActiveMatchState(matchRes.state);
      socketRef.current?.emit('match:join', data.activeMatchId);
    }
  }, []);

  const refreshHomeAndHistory = useCallback(async () => {
    const [homeRes, histRes, ledgerRes] = await Promise.all([
      apiRequest<{
        recentMatches: MatchSummary[];
        leaderboard: Array<{
          id: number;
          username: string | null;
          firstName: string;
          photoUrl: string | null;
          gamesPlayed: number;
          gamesWon: number;
        }>;
      }>('/api/home'),
      apiRequest<{ matches: MatchSummary[] }>('/api/history'),
      apiRequest<{
        wallet: WalletData;
        transactions: WalletTransaction[];
        deposits: DepositRecord[];
        withdrawals: WithdrawalRecord[];
      }>('/api/wallet/ledger'),
    ]);
    setRecentMatches(homeRes.recentMatches);
    setLeaderboard(homeRes.leaderboard);
    setFullHistory(histRes.matches);
    setWallet(ledgerRes.wallet);
    setTransactions(ledgerRes.transactions);
    setDepositsList(ledgerRes.deposits);
    setWithdrawalsList(ledgerRes.withdrawals);
  }, []);

  const connectSocket = useCallback(
    (token: string) => {
      if (socketRef.current) {
        socketRef.current.disconnect();
      }
      const socket = io({
        auth: { token },
        transports: ['websocket', 'polling'],
      });

      socket.on('connect', () => {
        setSocketConnected(true);
      });
      socket.on('disconnect', () => {
        setSocketConnected(false);
      });

      socket.on('match:found', (payload: { matchId: number; state: LudoGameState }) => {
        setSearchingState(null);
        setActiveRoom(null);
        setActiveMatchState(payload.state);
        socket.emit('match:join', payload.matchId);
      });

      socket.on('match:state', (nextState: LudoGameState) => {
        setActiveMatchState(nextState);
      });

      socket.on('match:completed', () => {
        refreshMe().catch(() => {});
        refreshHomeAndHistory().catch(() => {});
      });

      socket.on('match:cancelled', (payload: { reason?: string }) => {
        setActiveMatchState(null);
        notifyError(payload.reason || 'Match was cancelled and entry fees refunded.');
        refreshMe().catch(() => {});
        refreshHomeAndHistory().catch(() => {});
      });

      socket.on('match:error', (payload: { message: string }) => {
        notifyError(payload.message);
      });

      socket.on('room:updated', (room: PrivateRoomView) => {
        setActiveRoom(room);
      });

      socket.on('room:closed', () => {
        setActiveRoom(null);
        notifyError('Private room was closed.');
      });

      socket.on('matchmaking:timeout', (payload: { message: string }) => {
        setSearchingState(null);
        notifyError(payload.message);
      });

      socketRef.current = socket;
    },
    [refreshHomeAndHistory, refreshMe]
  );

  const completeLogin = useCallback(
    async (token: string) => {
      setPlayerToken(token);
      connectSocket(token);
      await refreshMe();
      await refreshHomeAndHistory();

      // Handle invite link room code (?room=CODE or Telegram start_param)
      const urlParams = new URLSearchParams(window.location.search);
      const roomParam =
        urlParams.get('room') ||
        window.Telegram?.WebApp?.initDataUnsafe?.start_param?.replace(/^room_/, '') ||
        (window.location.pathname.startsWith('/room/')
          ? window.location.pathname.replace('/room/', '').trim()
          : '');

      if (roomParam && /^[A-Za-z0-9]{4,10}$/.test(roomParam)) {
        try {
          const joined = await apiRequest<{ room: PrivateRoomView }>(
            `/api/rooms/${roomParam.toUpperCase()}/join`,
            { method: 'POST' }
          );
          setActiveRoom(joined.room);
          setPlayMode('private');
          setTab('play');
          socketRef.current?.emit('room:subscribe', joined.room.roomCode);
        } catch (err) {
          notifyError(err instanceof Error ? err.message : 'Unable to join invited room.');
        }
      }
    },
    [connectSocket, refreshHomeAndHistory, refreshMe]
  );

  useEffect(() => {
    const boot = async () => {
      try {
        const tg = window.Telegram?.WebApp;
        if (tg) {
          tg.ready();
          tg.expand();
          tg.setHeaderColor?.('#0B1117');
          tg.setBackgroundColor?.('#0B1117');
        }

        const config = await apiRequest<{
          previewAuthAllowed: boolean;
          botUsername: string | null;
        }>('/api/auth/config', { authType: 'none' });
        setPreviewAllowed(config.previewAuthAllowed);
        setBotUsername(config.botUsername);

        const initData = tg?.initData?.trim();
        if (initData) {
          const authRes = await apiRequest<{ token: string }>('/api/auth/telegram', {
            method: 'POST',
            body: { initData },
            authType: 'none',
          });
          await completeLogin(authRes.token);
        }
      } catch (err) {
        setAuthError(err instanceof Error ? err.message : 'Authentication initialization failed.');
      } finally {
        setBootLoading(false);
      }
    };

    boot();
    return () => {
      socketRef.current?.disconnect();
    };
  }, [completeLogin]);

  const handlePreviewSignIn = async (slot: 'player1' | 'player2' | 'player3' | 'player4') => {
    setAuthError(null);
    setBootLoading(true);
    try {
      const authRes = await apiRequest<{ token: string }>('/api/auth/preview-session', {
        method: 'POST',
        body: { slot },
        authType: 'none',
      });
      await completeLogin(authRes.token);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Preview login failed.');
    } finally {
      setBootLoading(false);
    }
  };

  const handleStartQuickMatch = async () => {
    setBannerError(null);
    try {
      const res = await apiRequest<{
        matched: boolean;
        matchId?: number;
        state?: LudoGameState;
        queuedCount?: number;
        needed?: number;
      }>('/api/matchmaking/join', {
        method: 'POST',
        body: { maxPlayers: selectedPlayers, entryFeeCents: selectedTierCents },
      });

      if (res.matched && res.state && res.matchId) {
        setSearchingState(null);
        setActiveMatchState(res.state);
        socketRef.current?.emit('match:join', res.matchId);
      } else {
        setSearchingState({
          queuedCount: res.queuedCount ?? 1,
          needed: res.needed ?? selectedPlayers,
        });
      }
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to enter matchmaking.');
    }
  };

  const handleCancelMatchmaking = async () => {
    try {
      await apiRequest('/api/matchmaking/cancel', { method: 'POST' });
      setSearchingState(null);
      notifySuccess('Matchmaking cancelled. No funds locked.');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Unable to cancel matchmaking.');
    }
  };

  const handleCreatePrivateRoom = async () => {
    try {
      const res = await apiRequest<{ room: PrivateRoomView }>('/api/rooms', {
        method: 'POST',
        body: { maxPlayers: selectedPlayers, entryFeeCents: selectedTierCents },
      });
      setActiveRoom(res.room);
      setPlayMode('private');
      setTab('play');
      socketRef.current?.emit('room:subscribe', res.room.roomCode);
      notifySuccess(`Room ${res.room.roomCode} created.`);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to create room.');
    }
  };

  const handleJoinPrivateRoom = async (code: string) => {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) {
      notifyError('Enter a room code.');
      return;
    }
    try {
      const res = await apiRequest<{ room: PrivateRoomView }>(`/api/rooms/${trimmed}/join`, {
        method: 'POST',
      });
      setActiveRoom(res.room);
      setPlayMode('private');
      setTab('play');
      setJoinCodeInput('');
      socketRef.current?.emit('room:subscribe', res.room.roomCode);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Unable to join room.');
    }
  };

  const handleToggleRoomReady = async () => {
    if (!activeRoom) return;
    try {
      const res = await apiRequest<{ room: PrivateRoomView }>(
        `/api/rooms/${activeRoom.roomCode}/ready`,
        { method: 'POST' }
      );
      setActiveRoom(res.room);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to toggle ready status.');
    }
  };

  const handleUpdateRoomConfig = async (nextMaxPlayers: 2 | 4, nextFeeCents: number) => {
    if (!activeRoom) return;
    try {
      const res = await apiRequest<{ room: PrivateRoomView }>(
        `/api/rooms/${activeRoom.roomCode}/settings`,
        {
          method: 'PATCH',
          body: { maxPlayers: nextMaxPlayers, entryFeeCents: nextFeeCents },
        }
      );
      setActiveRoom(res.room);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to update room settings.');
    }
  };

  const handleLeaveRoom = async () => {
    if (!activeRoom) return;
    try {
      const code = activeRoom.roomCode;
      await apiRequest(`/api/rooms/${code}/leave`, { method: 'POST' });
      socketRef.current?.emit('room:unsubscribe', code);
      setActiveRoom(null);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Failed to leave room.');
    }
  };

  const handleStartRoom = async () => {
    if (!activeRoom) return;
    try {
      const res = await apiRequest<{ matchId: number; state: LudoGameState }>(
        `/api/rooms/${activeRoom.roomCode}/start`,
        { method: 'POST' }
      );
      setActiveRoom(null);
      setActiveMatchState(res.state);
      socketRef.current?.emit('match:join', res.matchId);
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Cannot start match yet.');
    }
  };

  const handleScreenshotUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      notifyError('Please upload a PNG, JPEG, or WEBP screenshot.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      notifyError('Screenshot must be under 3 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setDepScreenshot(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSubmitDeposit = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = Math.round(Number(depAmountEtb) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      notifyError('Enter a valid deposit amount.');
      return;
    }

    setDepSubmitting(true);
    try {
      await apiRequest('/api/wallet/deposit', {
        method: 'POST',
        body: {
          method: depMethod,
          amountCents,
          transactionRef: depMethod === 'voucher' ? undefined : depTxRef,
          voucherCode: depMethod === 'voucher' ? depVoucher : undefined,
          senderPhone: depPhone || undefined,
          screenshotData: depMethod === 'voucher' ? undefined : depScreenshot,
        },
      });
      setDepTxRef('');
      setDepVoucher('');
      setDepScreenshot('');
      await refreshHomeAndHistory();
      notifySuccess('Deposit request submitted for treasury verification.');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Deposit submission failed.');
    } finally {
      setDepSubmitting(false);
    }
  };

  const handleSubmitWithdrawal = async (e: React.FormEvent) => {
    e.preventDefault();
    const amountCents = Math.round(Number(wdrAmountEtb) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      notifyError('Enter a valid withdrawal amount.');
      return;
    }

    setWdrSubmitting(true);
    try {
      await apiRequest('/api/wallet/withdraw', {
        method: 'POST',
        body: {
          method: wdrMethod,
          amountCents,
          accountNumber: wdrAccNumber,
          accountName: wdrAccName,
        },
      });
      setWdrAccNumber('');
      setWdrAccName('');
      await refreshHomeAndHistory();
      notifySuccess('Withdrawal request submitted and funds reserved.');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : 'Withdrawal request failed.');
    } finally {
      setWdrSubmitting(false);
    }
  };

  const prizePreview = useMemo(() => {
    const commissionPct = gameSettings?.commissionPercent ?? 10;
    const gross = selectedTierCents * selectedPlayers;
    const comm = Math.floor((gross * commissionPct) / 100);
    return { gross, comm, net: gross - comm };
  }, [gameSettings?.commissionPercent, selectedPlayers, selectedTierCents]);

  if (bootLoading) {
    return (
      <div className="min-h-screen bg-[#0B1117] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-slate-300">
          <Loader2 className="w-7 h-7 animate-spin text-amber-400" />
          <p className="text-sm">Verifying session...</p>
        </div>
      </div>
    );
  }

  // Unauthenticated Gate (Outside Telegram or awaiting preview player selection)
  if (!user || !getPlayerToken()) {
    return (
      <div className="min-h-screen bg-[#0B1117] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-3xl bg-[#131C26] border border-slate-800 p-6 sm:p-8 space-y-6 shadow-2xl">
          <div className="flex items-center gap-4">
            <div className="w-16 h-16 rounded-2xl overflow-hidden border border-amber-500/30 bg-slate-900 shrink-0 flex items-center justify-center">
              {!emblemError ? (
                <img
                  src="/src/assets/images/ludo_arena_emblem_1797319085633.jpg"
                  alt="EthioLudo Arena emblem"
                  referrerPolicy="no-referrer"
                  onError={() => setEmblemError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Gamepad2 className="w-8 h-8 text-amber-400" />
              )}
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white">EthioLudo Arena</h1>
              <p className="text-xs text-slate-400 mt-1">
                Multiplayer Ludo · Telegram Mini App
              </p>
            </div>
          </div>

          {authError && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {authError}
            </div>
          )}

          {previewAllowed ? (
            <div className="space-y-4">
              <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-3.5 text-xs text-slate-300 leading-relaxed">
                Browser Preview Mode is active because no Telegram WebApp initData was detected. Choose a test player seat below to play real multiplayer matches across separate tabs.
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    { slot: 'player1', label: 'Abebe (Seat 1)' },
                    { slot: 'player2', label: 'Tigist (Seat 2)' },
                    { slot: 'player3', label: 'Dawit (Seat 3)' },
                    { slot: 'player4', label: 'Sara (Seat 4)' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.slot}
                    type="button"
                    onClick={() => handlePreviewSignIn(item.slot)}
                    className="min-h-[46px] px-3 rounded-xl bg-amber-500 text-slate-950 font-semibold text-xs sm:text-sm hover:bg-amber-400 transition-colors"
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-slate-900/80 border border-slate-800 p-4 text-sm text-slate-300 space-y-2">
              <p>Open this application inside Telegram to authenticate securely with your Telegram account.</p>
              {botUsername && (
                <p className="font-mono text-xs text-amber-400">@{botUsername}</p>
              )}
            </div>
          )}

          <div className="pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
            <span>Operations Console</span>
            <button
              type="button"
              onClick={onNavigateAdmin}
              className="text-amber-400 hover:text-amber-300 font-medium min-h-[36px] px-2"
            >
              Open Admin Dashboard →
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Active Live Match View
  if (activeMatchState) {
    return (
      <LudoBoard
        state={activeMatchState}
        currentUserId={user.id}
        socketConnected={socketConnected}
        onRollDice={() => {
          socketRef.current?.emit('match:roll', { matchId: activeMatchState.matchId });
        }}
        onMoveToken={(tokenIndex) => {
          socketRef.current?.emit('match:move', {
            matchId: activeMatchState.matchId,
            tokenIndex,
          });
        }}
        onResign={() => {
          socketRef.current?.emit('match:resign', { matchId: activeMatchState.matchId });
        }}
        onExitCompleted={async () => {
          setActiveMatchState(null);
          await refreshMe();
          await refreshHomeAndHistory();
          setTab('home');
        }}
      />
    );
  }

  const winRate =
    user.gamesPlayed > 0 ? Math.round((user.gamesWon / user.gamesPlayed) * 100) : 0;

  return (
    <div className="min-h-screen bg-[#0B1117] text-slate-100 pb-20 md:pb-6">
      {/* Compact Sticky Top Bar */}
      <header className="sticky top-0 z-30 h-14 px-4 border-b border-slate-800/80 bg-[#0B1117]/95 backdrop-blur-md">
        <div className="max-w-6xl mx-auto h-full flex items-center justify-between gap-6">
          <span className="text-base sm:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
            EthioLudo Arena
          </span>

          {/* Desktop Inline Nav */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            {(
              [
                { id: 'home', label: 'Home' },
                { id: 'play', label: 'Play' },
                { id: 'wallet', label: 'Wallet' },
                { id: 'history', label: 'History' },
                { id: 'profile', label: 'Profile' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`whitespace-nowrap shrink-0 py-1 transition-colors ${
                  tab === item.id
                    ? 'text-amber-400 border-b-2 border-amber-400'
                    : 'hover:text-white'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setTab('wallet')}
              className="min-h-[38px] px-3 rounded-lg bg-[#131C26] border border-slate-800 text-xs font-mono text-amber-400 hover:border-amber-500/40 whitespace-nowrap"
            >
              {formatEtb(wallet?.availableCents ?? 0)} ETB
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 py-5 space-y-5">
        {/* Global Virtual Mode Regulatory Notice */}
        {paySettings && !paySettings.realMoneyEnabled && (
          <div className="rounded-2xl bg-amber-500/10 border border-amber-500/30 px-4 py-3 flex items-start gap-3 text-xs text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Virtual Balance Mode active: Cash payouts and real-money wagering remain disabled pending Ethiopian regulatory approval. All matches and ledger records use non-withdrawable virtual ETB credits.
            </span>
          </div>
        )}

        {bannerError && (
          <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 px-4 py-3 text-xs sm:text-sm text-rose-300 flex items-center justify-between gap-3">
            <span>{bannerError}</span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="text-rose-200 font-medium text-xs"
            >
              Dismiss
            </button>
          </div>
        )}

        {bannerSuccess && (
          <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 px-4 py-3 text-xs sm:text-sm text-emerald-300 flex items-center justify-between gap-3">
            <span>{bannerSuccess}</span>
            <button
              type="button"
              onClick={() => setBannerSuccess(null)}
              className="text-emerald-200 font-medium text-xs"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* HOME TAB */}
        {tab === 'home' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-5 items-stretch">
              {/* Primary Balance & Action Hub */}
              <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5 sm:p-6 flex flex-col justify-between gap-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-xs text-slate-400">
                      Available Virtual Balance
                    </div>
                    <div className="text-3xl sm:text-4xl font-bold font-mono text-white mt-1">
                      {formatEtb(wallet?.availableCents ?? 0)} <span className="text-base text-amber-400">ETB</span>
                    </div>
                    <div className="text-xs text-slate-400 mt-1.5 font-mono">
                      Reserved: {formatEtb(wallet?.reservedCents ?? 0)} ETB
                    </div>
                  </div>
                  <div className="w-14 h-14 rounded-2xl overflow-hidden border border-slate-700 shrink-0 hidden sm:block">
                    {!emblemError ? (
                      <img
                        src="/src/assets/images/ludo_arena_emblem_1797319085633.jpg"
                        alt="Arena emblem"
                        referrerPolicy="no-referrer"
                        onError={() => setEmblemError(true)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Gamepad2 className="w-full h-full p-3 text-amber-400" />
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setPlayMode('quick');
                      setTab('play');
                    }}
                    className="min-h-[48px] px-4 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 transition-colors flex items-center justify-center gap-2"
                  >
                    <Swords className="w-4 h-4" />
                    <span>Quick Match</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlayMode('private');
                      setTab('play');
                    }}
                    className="min-h-[48px] px-4 rounded-xl bg-slate-800 border border-slate-700 text-white font-semibold text-sm hover:bg-slate-700 transition-colors flex items-center justify-center gap-2"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Create Private Room</span>
                  </button>
                </div>
              </div>

              {/* Join Room by Code */}
              <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5 sm:p-6 flex flex-col justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold text-white">Join Room by Code</h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Enter a 6-character invitation code shared by a friend to enter their table.
                  </p>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleJoinPrivateRoom(joinCodeInput);
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    maxLength={8}
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                    placeholder="ROOM CODE"
                    className="flex-1 min-h-[46px] px-3.5 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono uppercase tracking-wider text-white placeholder:text-slate-500 focus:outline-none focus:border-amber-400"
                  />
                  <button
                    type="submit"
                    className="min-h-[46px] px-4 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-500 transition-colors flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <LogIn className="w-4 h-4" />
                    <span>Join</span>
                  </button>
                </form>

                <div className="pt-2 border-t border-slate-800/70 flex items-center justify-between text-xs text-slate-400">
                  <span>Need virtual credits?</span>
                  <button
                    type="button"
                    onClick={() => {
                      setWalletSubTab('deposit');
                      setTab('wallet');
                    }}
                    className="text-amber-400 hover:text-amber-300 font-medium"
                  >
                    Open Deposit Form →
                  </button>
                </div>
              </div>
            </div>

            {/* Recent Matches & Leaderboard */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <section className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-base font-semibold text-white">Recent Matches</h2>
                  <button
                    type="button"
                    onClick={() => setTab('history')}
                    className="text-xs text-amber-400 hover:text-amber-300"
                  >
                    View all
                  </button>
                </div>
                {recentMatches.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    No matches played yet. Start a Quick Match or Private Room.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/70">
                    {recentMatches.map((m) => {
                      const won = m.winnerUserId === user.id;
                      return (
                        <div
                          key={m.matchCode}
                          className="py-3 flex items-center justify-between gap-3 text-sm"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-xs text-slate-200 truncate">
                              {m.matchCode}
                            </div>
                            <div className="text-xs text-slate-400 mt-0.5">
                              {m.maxPlayers}P {m.mode} · Entry {formatEtb(m.entryFeeCents)} ETB
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div
                              className={`text-xs font-semibold ${
                                m.status === 'cancelled'
                                  ? 'text-slate-400'
                                  : won
                                  ? 'text-emerald-400'
                                  : m.status === 'active'
                                  ? 'text-amber-400'
                                  : 'text-rose-400'
                              }`}
                            >
                              {m.status === 'cancelled'
                                ? 'Refunded'
                                : m.status === 'active'
                                ? 'Live'
                                : won
                                ? `+${formatEtb(m.prizePoolCents)} ETB`
                                : 'Lost'}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              <section className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5">
                <div className="flex items-center justify-between mb-4">
                  <h2 className="text-base font-semibold text-white">Leaderboard</h2>
                  <Trophy className="w-4 h-4 text-amber-400" />
                </div>
                {leaderboard.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    Leaderboard populates as matches finish.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/70">
                    {leaderboard.map((row, index) => (
                      <div
                        key={row.id}
                        className="py-2.5 flex items-center justify-between gap-3 text-sm"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-mono text-xs text-slate-400 w-5">
                            #{index + 1}
                          </span>
                          <span className="text-slate-100 font-medium truncate">
                            {row.firstName} {row.username ? `(@${row.username})` : ''}
                          </span>
                        </div>
                        <div className="font-mono text-xs text-slate-300 shrink-0">
                          {row.gamesWon}W / {row.gamesPlayed}G
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {/* PLAY TAB */}
        {tab === 'play' && (
          <div className="max-w-3xl mx-auto space-y-5">
            {activeRoom ? (
              <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5 sm:p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-4">
                  <div>
                    <div className="text-xs text-slate-400">Private Room Lobby</div>
                    <div className="text-2xl font-bold font-mono text-amber-400 tracking-wider mt-0.5">
                      {activeRoom.roomCode}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        const url = `${window.location.origin}/?room=${activeRoom.roomCode}`;
                        navigator.clipboard?.writeText(url);
                        setCopiedCode(true);
                        setTimeout(() => setCopiedCode(false), 1800);
                      }}
                      className="min-h-[42px] px-3.5 rounded-xl border border-slate-700 bg-slate-900 text-xs font-medium text-slate-200 hover:bg-slate-800 flex items-center gap-1.5"
                    >
                      {copiedCode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                      <span>{copiedCode ? 'Invite Copied' : 'Copy Invite Link'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleLeaveRoom}
                      className="min-h-[42px] px-3.5 rounded-xl border border-rose-500/30 bg-rose-500/10 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
                    >
                      Leave Room
                    </button>
                  </div>
                </div>

                {/* Owner Room Configuration */}
                {activeRoom.ownerUserId === user.id && (
                  <div className="rounded-2xl bg-slate-900/70 border border-slate-800 p-4 space-y-3">
                    <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                      <Settings className="w-3.5 h-3.5 text-amber-400" />
                      <span>Room Owner Settings</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Format</label>
                        <div className="grid grid-cols-2 gap-2">
                          {[2, 4].map((cnt) => (
                            <button
                              key={cnt}
                              type="button"
                              onClick={() =>
                                handleUpdateRoomConfig(cnt as 2 | 4, activeRoom.entryFeeCents)
                              }
                              className={`min-h-[40px] rounded-lg text-xs font-semibold border ${
                                activeRoom.maxPlayers === cnt
                                  ? 'bg-amber-500 text-slate-950 border-amber-400'
                                  : 'bg-slate-900 text-slate-300 border-slate-700'
                              }`}
                            >
                              {cnt} Players
                            </button>
                          ))}
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs text-slate-400 mb-1">Entry Tier</label>
                        <select
                          value={activeRoom.entryFeeCents}
                          onChange={(e) =>
                            handleUpdateRoomConfig(
                              activeRoom.maxPlayers,
                              Number(e.target.value)
                            )
                          }
                          className="w-full min-h-[40px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-white"
                        >
                          {(gameSettings?.entryTiersJson ?? [1000, 2500, 5000]).map((tier) => (
                            <option key={tier} value={tier}>
                              {formatEtb(tier)} ETB
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}

                {/* Player Slots */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between text-xs text-slate-400">
                    <span>
                      Players Seated ({activeRoom.members.length}/{activeRoom.maxPlayers})
                    </span>
                    <span className="font-mono text-amber-400">
                      Entry: {formatEtb(activeRoom.entryFeeCents)} ETB
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {Array.from({ length: activeRoom.maxPlayers }).map((_, idx) => {
                      const member = activeRoom.members.find((m) => m.seatIndex === idx);
                      return (
                        <div
                          key={idx}
                          className="rounded-2xl border border-slate-800 bg-slate-900/60 p-3.5 flex items-center justify-between gap-3"
                        >
                          {member ? (
                            <>
                              <div className="min-w-0">
                                <div className="text-sm font-medium text-white truncate">
                                  {member.firstName} {member.isOwner ? '(Host)' : ''}
                                </div>
                                <div className="text-xs text-slate-400 capitalize">
                                  Seat {idx + 1} · {member.color}
                                </div>
                              </div>
                              <span
                                className={`text-xs font-semibold ${
                                  member.isReady ? 'text-emerald-400' : 'text-amber-400'
                                }`}
                              >
                                {member.isReady ? 'Ready' : 'Waiting'}
                              </span>
                            </>
                          ) : (
                            <span className="text-xs text-slate-500">
                              Open Seat {idx + 1} — waiting for friend...
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={handleToggleRoomReady}
                    className="flex-1 min-h-[48px] px-4 rounded-xl border border-slate-700 bg-slate-800 text-sm font-semibold text-white hover:bg-slate-700"
                  >
                    Toggle Ready
                  </button>
                  {activeRoom.ownerUserId === user.id && (
                    <button
                      type="button"
                      onClick={handleStartRoom}
                      className="flex-1 min-h-[48px] px-4 rounded-xl bg-amber-500 text-slate-950 text-sm font-semibold hover:bg-amber-400"
                    >
                      Lock Entry & Start Match
                    </button>
                  )}
                </div>
              </div>
            ) : searchingState ? (
              <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-8 text-center space-y-5">
                <Loader2 className="w-10 h-10 animate-spin text-amber-400 mx-auto" />
                <div>
                  <h2 className="text-xl font-semibold text-white">Searching for Opponents</h2>
                  <p className="text-sm text-slate-400 mt-1">
                    {selectedPlayers}-Player Ludo · Entry {formatEtb(selectedTierCents)} ETB
                  </p>
                  <p className="font-mono text-xs text-emerald-400 mt-2">
                    Players matched: {searchingState.queuedCount} / {searchingState.needed}
                  </p>
                  <p className="text-xs text-slate-500 mt-2">
                    Your entry funds remain in Available Balance until the match forms.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleCancelMatchmaking}
                  className="min-h-[46px] px-6 rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-300 text-sm font-medium hover:bg-rose-500/20"
                >
                  Cancel Search
                </button>
              </div>
            ) : (
              <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5 sm:p-6 space-y-6">
                {/* Segmented Mode Control */}
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-900 rounded-xl border border-slate-800">
                  <button
                    type="button"
                    onClick={() => setPlayMode('quick')}
                    className={`min-h-[44px] rounded-lg text-sm font-semibold transition-colors ${
                      playMode === 'quick'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Quick Match
                  </button>
                  <button
                    type="button"
                    onClick={() => setPlayMode('private')}
                    className={`min-h-[44px] rounded-lg text-sm font-semibold transition-colors ${
                      playMode === 'private'
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Private Room
                  </button>
                </div>

                {/* Player Count */}
                <div>
                  <label className="block text-xs text-slate-400 mb-2">Match Format</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      disabled={!gameSettings?.twoPlayerEnabled}
                      onClick={() => setSelectedPlayers(2)}
                      className={`min-h-[54px] px-4 rounded-2xl border text-left transition-colors ${
                        selectedPlayers === 2
                          ? 'border-amber-400 bg-amber-500/10 text-white'
                          : 'border-slate-800 bg-slate-900/60 text-slate-400'
                      }`}
                    >
                      <div className="text-sm font-semibold flex items-center gap-2">
                        <Users className="w-4 h-4 text-amber-400" />
                        <span>2 Players (1v1)</span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">Head-to-head classic</div>
                    </button>

                    <button
                      type="button"
                      disabled={!gameSettings?.fourPlayerEnabled}
                      onClick={() => setSelectedPlayers(4)}
                      className={`min-h-[54px] px-4 rounded-2xl border text-left transition-colors ${
                        selectedPlayers === 4
                          ? 'border-amber-400 bg-amber-500/10 text-white'
                          : 'border-slate-800 bg-slate-900/60 text-slate-400'
                      }`}
                    >
                      <div className="text-sm font-semibold flex items-center gap-2">
                        <Users className="w-4 h-4 text-emerald-400" />
                        <span>4 Players</span>
                      </div>
                      <div className="text-xs text-slate-400 mt-0.5">Full 4-corner arena</div>
                    </button>
                  </div>
                </div>

                {/* Entry Tiers */}
                <div>
                  <label className="block text-xs text-slate-400 mb-2">Entry Tier (ETB)</label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {(gameSettings?.entryTiersJson ?? [1000, 2500, 5000]).map((tier) => (
                      <button
                        key={tier}
                        type="button"
                        onClick={() => setSelectedTierCents(tier)}
                        className={`min-h-[48px] px-3 rounded-xl border font-mono text-sm font-semibold transition-colors ${
                          selectedTierCents === tier
                            ? 'border-amber-400 bg-amber-500 text-slate-950'
                            : 'border-slate-800 bg-slate-900 text-slate-200 hover:border-slate-700'
                        }`}
                      >
                        {formatEtb(tier)} ETB
                      </button>
                    ))}
                  </div>
                </div>

                {/* Server Prize Breakdown */}
                <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4 grid grid-cols-3 gap-3 text-xs">
                  <div>
                    <div className="text-slate-400">Total Pot</div>
                    <div className="font-mono text-sm font-semibold text-white mt-0.5">
                      {formatEtb(prizePreview.gross)} ETB
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">
                      Commission ({gameSettings?.commissionPercent ?? 10}%)
                    </div>
                    <div className="font-mono text-sm font-semibold text-slate-300 mt-0.5">
                      {formatEtb(prizePreview.comm)} ETB
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400">Winner Payout</div>
                    <div className="font-mono text-sm font-semibold text-emerald-400 mt-0.5">
                      {formatEtb(prizePreview.net)} ETB
                    </div>
                  </div>
                </div>

                {playMode === 'quick' ? (
                  <button
                    type="button"
                    onClick={handleStartQuickMatch}
                    className="w-full min-h-[50px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 transition-colors"
                  >
                    Find Opponent ({formatEtb(selectedTierCents)} ETB)
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleCreatePrivateRoom}
                    className="w-full min-h-[50px] rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-500 transition-colors"
                  >
                    Create Private Room ({formatEtb(selectedTierCents)} ETB)
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* WALLET TAB */}
        {tab === 'wallet' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-2xl bg-[#131C26] border border-slate-800/80 p-5">
                <div className="text-xs text-slate-400">Available Virtual Balance</div>
                <div className="text-2xl font-bold font-mono text-white mt-1">
                  {formatEtb(wallet?.availableCents ?? 0)} ETB
                </div>
              </div>
              <div className="rounded-2xl bg-[#131C26] border border-slate-800/80 p-5">
                <div className="text-xs text-slate-400">Reserved (In Matches / Withdrawals)</div>
                <div className="text-2xl font-bold font-mono text-amber-400 mt-1">
                  {formatEtb(wallet?.reservedCents ?? 0)} ETB
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-1 p-1 bg-[#131C26] rounded-xl border border-slate-800 max-w-md">
              {(
                [
                  { id: 'deposit', label: 'Deposit' },
                  { id: 'withdraw', label: 'Withdraw' },
                  { id: 'ledger', label: 'Ledger' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setWalletSubTab(t.id)}
                  className={`min-h-[42px] rounded-lg text-xs sm:text-sm font-semibold ${
                    walletSubTab === t.id
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {walletSubTab === 'deposit' && (
              <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr] gap-5 items-start">
                <form
                  onSubmit={handleSubmitDeposit}
                  className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5 space-y-4"
                >
                  <h2 className="text-base font-semibold text-white">Submit Deposit Request</h2>

                  {paySettings && (
                    <div className="rounded-2xl bg-slate-900/80 border border-slate-800 p-4 text-xs space-y-2">
                      <div className="text-slate-300 leading-relaxed">
                        {paySettings.paymentInstructions}
                      </div>
                      <div className="pt-2 border-t border-slate-800 grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono">
                        <div>
                          <span className="text-slate-400">Telebirr: </span>
                          <span className="text-amber-400">{paySettings.telebirrNumber}</span>
                          <div className="text-slate-500">{paySettings.telebirrName}</div>
                        </div>
                        <div>
                          <span className="text-slate-400">CBE Birr: </span>
                          <span className="text-emerald-400">{paySettings.cbeBirrNumber}</span>
                          <div className="text-slate-500">{paySettings.cbeBirrName}</div>
                        </div>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs text-slate-400 mb-1.5">Payment Method</label>
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => setDepMethod('telebirr')}
                        className={`min-h-[42px] rounded-xl text-xs font-semibold border ${
                          depMethod === 'telebirr'
                            ? 'border-amber-400 bg-amber-500 text-slate-950'
                            : 'border-slate-700 bg-slate-900 text-slate-300'
                        }`}
                      >
                        Telebirr
                      </button>
                      <button
                        type="button"
                        onClick={() => setDepMethod('cbe_birr')}
                        className={`min-h-[42px] rounded-xl text-xs font-semibold border ${
                          depMethod === 'cbe_birr'
                            ? 'border-amber-400 bg-amber-500 text-slate-950'
                            : 'border-slate-700 bg-slate-900 text-slate-300'
                        }`}
                      >
                        CBE Birr
                      </button>
                      {paySettings?.voucherEnabled && (
                        <button
                          type="button"
                          onClick={() => setDepMethod('voucher')}
                          className={`min-h-[42px] rounded-xl text-xs font-semibold border ${
                            depMethod === 'voucher'
                              ? 'border-amber-400 bg-amber-500 text-slate-950'
                              : 'border-slate-700 bg-slate-900 text-slate-300'
                          }`}
                        >
                          Voucher
                        </button>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Amount (ETB)</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={depAmountEtb}
                      onChange={(e) => setDepAmountEtb(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                    />
                  </div>

                  {depMethod === 'voucher' ? (
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Voucher Code</label>
                      <input
                        type="text"
                        required
                        value={depVoucher}
                        onChange={(e) => setDepVoucher(e.target.value)}
                        placeholder="Enter voucher code"
                        className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                      />
                    </div>
                  ) : (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">
                            Transaction Reference
                          </label>
                          <input
                            type="text"
                            required
                            value={depTxRef}
                            onChange={(e) => setDepTxRef(e.target.value)}
                            placeholder="e.g. TXN839201"
                            className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">
                            Sender Phone (Optional)
                          </label>
                          <input
                            type="tel"
                            value={depPhone}
                            onChange={(e) => setDepPhone(e.target.value)}
                            placeholder="09..."
                            className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-xs text-slate-400 mb-1">
                          Payment Screenshot
                        </label>
                        <label className="min-h-[56px] px-4 py-3 rounded-xl border border-dashed border-slate-700 bg-slate-900/60 flex items-center justify-center gap-2 text-xs text-slate-300 cursor-pointer hover:border-amber-400/60">
                          <Upload className="w-4 h-4 text-amber-400" />
                          <span>{depScreenshot ? 'Screenshot attached (click to change)' : 'Upload PNG/JPG screenshot'}</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            onChange={handleScreenshotUpload}
                            className="sr-only"
                          />
                        </label>
                        {depScreenshot && (
                          <img
                            src={depScreenshot}
                            alt="Uploaded payment receipt"
                            className="mt-2 max-h-36 rounded-xl border border-slate-700 object-contain"
                          />
                        )}
                      </div>
                    </>
                  )}

                  <button
                    type="submit"
                    disabled={depSubmitting || !paySettings?.depositsEnabled}
                    className="w-full min-h-[48px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 disabled:opacity-50"
                  >
                    {depSubmitting ? 'Submitting...' : 'Submit Deposit for Review'}
                  </button>
                </form>

                {/* Recent Deposits Status */}
                <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5">
                  <h3 className="text-base font-semibold text-white mb-3">Deposit Requests</h3>
                  {depositsList.length === 0 ? (
                    <div className="py-8 text-center text-sm text-slate-400">
                      No deposit requests yet.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-800/70">
                      {depositsList.map((d) => (
                        <div key={d.id} className="py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-mono text-xs text-white truncate">
                              {d.reference} · {d.method.toUpperCase()}
                            </div>
                            <div className="text-xs text-slate-400 mt-0.5">
                              Ref: {d.transactionRef || d.voucherCode || 'N/A'}
                            </div>
                            {d.adminNote && (
                              <div className="text-xs text-slate-400 mt-0.5">Note: {d.adminNote}</div>
                            )}
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono text-sm font-semibold text-white">
                              {formatEtb(d.amountCents)} ETB
                            </div>
                            <div
                              className={`text-xs font-medium capitalize ${
                                d.status === 'approved'
                                  ? 'text-emerald-400'
                                  : d.status === 'rejected'
                                  ? 'text-rose-400'
                                  : 'text-amber-400'
                              }`}
                            >
                              {d.status}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {walletSubTab === 'withdraw' && (
              <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr] gap-5 items-start">
                <form
                  onSubmit={handleSubmitWithdrawal}
                  className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5 space-y-4"
                >
                  <h2 className="text-base font-semibold text-white">Request Withdrawal</h2>

                  {paySettings && !paySettings.realMoneyEnabled && (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-xs text-amber-200">
                      Cash withdrawals are currently locked because the platform is operating with non-withdrawable virtual balances pending Ethiopian regulatory approval.
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setWdrMethod('telebirr')}
                      className={`min-h-[42px] rounded-xl text-xs font-semibold border ${
                        wdrMethod === 'telebirr'
                          ? 'border-amber-400 bg-amber-500 text-slate-950'
                          : 'border-slate-700 bg-slate-900 text-slate-300'
                      }`}
                    >
                      Telebirr
                    </button>
                    <button
                      type="button"
                      onClick={() => setWdrMethod('cbe_birr')}
                      className={`min-h-[42px] rounded-xl text-xs font-semibold border ${
                        wdrMethod === 'cbe_birr'
                          ? 'border-amber-400 bg-amber-500 text-slate-950'
                          : 'border-slate-700 bg-slate-900 text-slate-300'
                      }`}
                    >
                      CBE Birr
                    </button>
                  </div>

                  <div>
                    <label className="block text-xs text-slate-400 mb-1">Amount (ETB)</label>
                    <input
                      type="number"
                      min="1"
                      required
                      value={wdrAmountEtb}
                      onChange={(e) => setWdrAmountEtb(e.target.value)}
                      className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">
                        Receiving Account / Phone
                      </label>
                      <input
                        type="text"
                        required
                        value={wdrAccNumber}
                        onChange={(e) => setWdrAccNumber(e.target.value)}
                        placeholder="09... or account no."
                        className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-xs text-slate-400 mb-1">Account Holder Name</label>
                      <input
                        type="text"
                        required
                        value={wdrAccName}
                        onChange={(e) => setWdrAccName(e.target.value)}
                        placeholder="Full name"
                        className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={wdrSubmitting || !paySettings?.realMoneyEnabled}
                    className="w-full min-h-[48px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400 disabled:opacity-40"
                  >
                    {wdrSubmitting ? 'Reserving...' : 'Submit Withdrawal Request'}
                  </button>
                </form>

                <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5">
                  <h3 className="text-base font-semibold text-white mb-3">Withdrawal History</h3>
                  {withdrawalsList.length === 0 ? (
                    <div className="py-8 text-center text-sm text-slate-400">
                      No withdrawal requests submitted.
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-800/70">
                      {withdrawalsList.map((w) => (
                        <div key={w.id} className="py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="font-mono text-xs text-white truncate">
                              {w.reference} · {w.method.toUpperCase()}
                            </div>
                            <div className="text-xs text-slate-400 mt-0.5">
                              {w.accountName} ({w.accountNumber})
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-mono text-sm font-semibold text-white">
                              {formatEtb(w.amountCents)} ETB
                            </div>
                            <div
                              className={`text-xs font-medium capitalize ${
                                w.status === 'paid'
                                  ? 'text-emerald-400'
                                  : w.status === 'rejected'
                                  ? 'text-rose-400'
                                  : 'text-amber-400'
                              }`}
                            >
                              {w.status}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {walletSubTab === 'ledger' && (
              <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5">
                <h2 className="text-base font-semibold text-white mb-4">Transaction Ledger</h2>
                {transactions.length === 0 ? (
                  <div className="py-8 text-center text-sm text-slate-400">
                    No ledger transactions recorded yet.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs sm:text-sm">
                      <thead className="border-b border-slate-800 text-slate-400 text-xs">
                        <tr>
                          <th className="py-2.5 pr-3">Reference</th>
                          <th className="py-2.5 pr-3">Description</th>
                          <th className="py-2.5 pr-3 text-right">Amount</th>
                          <th className="py-2.5 text-right">Available After</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {transactions.map((tx) => (
                          <tr key={tx.id}>
                            <td className="py-3 pr-3 font-mono text-xs text-slate-300 whitespace-nowrap">
                              {tx.reference}
                            </td>
                            <td className="py-3 pr-3 text-slate-200">{tx.description}</td>
                            <td
                              className={`py-3 pr-3 text-right font-mono whitespace-nowrap ${
                                tx.direction === 'credit' ? 'text-emerald-400' : 'text-rose-400'
                              }`}
                            >
                              {tx.direction === 'credit' ? '+' : '-'}
                              {formatEtb(tx.amountCents)}
                            </td>
                            <td className="py-3 text-right font-mono text-slate-300 whitespace-nowrap">
                              {formatEtb(tx.availableAfterCents)} ETB
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* HISTORY TAB */}
        {tab === 'history' && (
          <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-5">
            <h2 className="text-lg font-semibold text-white mb-4">Match History</h2>
            {fullHistory.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-400">
                You have not played any matches yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="border-b border-slate-800 text-slate-400 text-xs">
                    <tr>
                      <th className="py-2.5 pr-3">Match</th>
                      <th className="py-2.5 pr-3">Format</th>
                      <th className="py-2.5 pr-3 text-right">Entry</th>
                      <th className="py-2.5 pr-3 text-right">Prize Pool</th>
                      <th className="py-2.5 text-right">Outcome</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {fullHistory.map((m) => {
                      const won = m.winnerUserId === user.id;
                      return (
                        <tr key={m.matchCode}>
                          <td className="py-3 pr-3 font-mono text-xs text-slate-200">
                            {m.matchCode}
                          </td>
                          <td className="py-3 pr-3 text-slate-300 capitalize">
                            {m.maxPlayers}P {m.mode} · {m.color}
                          </td>
                          <td className="py-3 pr-3 text-right font-mono text-slate-300">
                            {formatEtb(m.entryFeeCents)}
                          </td>
                          <td className="py-3 pr-3 text-right font-mono text-slate-300">
                            {formatEtb(m.prizePoolCents)}
                          </td>
                          <td
                            className={`py-3 text-right font-semibold ${
                              m.status === 'cancelled'
                                ? 'text-slate-400'
                                : won
                                ? 'text-emerald-400'
                                : m.status === 'active'
                                ? 'text-amber-400'
                                : 'text-rose-400'
                            }`}
                          >
                            {m.status === 'cancelled'
                              ? 'Refunded'
                              : m.status === 'active'
                              ? 'In Progress'
                              : won
                              ? 'Won'
                              : 'Lost'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* PROFILE TAB */}
        {tab === 'profile' && (
          <div className="max-w-2xl mx-auto space-y-5">
            <div className="rounded-3xl bg-[#131C26] border border-slate-800/80 p-6 flex items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 rounded-2xl bg-amber-500/20 border border-amber-500/40 flex items-center justify-center text-xl font-bold text-amber-400 shrink-0">
                  {user.firstName.slice(0, 1).toUpperCase()}
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-bold text-white truncate">
                    {user.firstName} {user.lastName || ''}
                  </h2>
                  <div className="text-xs text-slate-400 font-mono truncate">
                    {user.username ? `@${user.username}` : 'Telegram Player'} · ID {user.telegramId}
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {[
                { label: 'Games Played', value: user.gamesPlayed },
                { label: 'Wins', value: user.gamesWon },
                { label: 'Losses', value: user.gamesLost },
                { label: 'Win Rate', value: `${winRate}%` },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="rounded-2xl bg-[#131C26] border border-slate-800/80 p-4"
                >
                  <div className="text-xs text-slate-400">{stat.label}</div>
                  <div className="text-xl font-bold font-mono text-white mt-1">
                    {stat.value}
                  </div>
                </div>
              ))}
            </div>

            <div className="rounded-2xl bg-[#131C26] border border-slate-800/80 p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-400">
              <span>Administration Console</span>
              <div className="flex items-center gap-3">
                {previewAllowed && (
                  <button
                    type="button"
                    onClick={() => {
                      socketRef.current?.disconnect();
                      setPlayerToken(null);
                      setUser(null);
                      setWallet(null);
                    }}
                    className="min-h-[38px] px-3 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 flex items-center gap-1.5"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Switch Preview Player</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onNavigateAdmin}
                  className="min-h-[38px] px-3 rounded-lg bg-slate-800 text-amber-400 hover:bg-slate-700 font-medium"
                >
                  Admin Dashboard
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Fixed Mobile Bottom Tab Bar (Thumb Zone) */}
      <nav className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-[#0B1117]/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-5 items-center">
        {(
          [
            { id: 'home', label: 'Home', Icon: Home },
            { id: 'play', label: 'Play', Icon: Gamepad2 },
            { id: 'wallet', label: 'Wallet', Icon: WalletIcon },
            { id: 'history', label: 'History', Icon: History },
            { id: 'profile', label: 'Profile', Icon: User },
          ] as const
        ).map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`h-full flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors ${
                active ? 'text-amber-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span>{label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
