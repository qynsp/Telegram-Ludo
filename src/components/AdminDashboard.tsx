import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  ArrowDownToLine,
  ArrowUpFromLine,
  Users,
  Swords,
  CreditCard,
  Sliders,
  FileText,
  LogOut,
  Search,
  Eye,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  ArrowLeft,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, getAdminToken, setAdminToken } from '../lib/api.ts';
import { formatEtb } from '../shared/ludo.ts';
import type { DepositRecord, GameSettingsData, WithdrawalRecord } from '../types/app.ts';

type AdminSection =
  | 'overview'
  | 'deposits'
  | 'withdrawals'
  | 'players'
  | 'matches'
  | 'payment-settings'
  | 'game-settings'
  | 'audit-logs';

interface AdminPaymentSettingsFull {
  telebirrNumber: string;
  telebirrName: string;
  cbeBirrNumber: string;
  cbeBirrName: string;
  voucherEnabled: boolean;
  depositsEnabled: boolean;
  withdrawalsEnabled: boolean;
  realMoneyEnabled: boolean;
  minDepositCents: number;
  maxDepositCents: number;
  minWithdrawalCents: number;
  maxWithdrawalCents: number;
  paymentInstructions: string;
}

export const AdminDashboard: React.FC<{ onBackToApp: () => void }> = ({ onBackToApp }) => {
  const [authLoading, setAuthLoading] = useState(true);
  const [needsBootstrap, setNeedsBootstrap] = useState(false);
  const [adminUser, setAdminUser] = useState<{ id: number; username: string; role: string } | null>(
    null
  );

  const [loginUsername, setLoginUsername] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const [section, setSection] = useState<AdminSection>('overview');
  const [actionMsg, setActionMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Overview
  const [metrics, setMetrics] = useState({
    totalUsers: 0,
    activePlayers24h: 0,
    totalMatches: 0,
    completedMatches: 0,
    activeMatches: 0,
    pendingDeposits: 0,
    pendingWithdrawals: 0,
    totalCommissionCents: 0,
  });
  const [recentAudits, setRecentAudits] = useState<
    Array<{
      id: number;
      action: string;
      targetType: string;
      targetId: string;
      detailsJson: Record<string, unknown>;
      createdAt: string;
      adminUsername: string;
    }>
  >([]);

  // Deposits
  const [depositFilter, setDepositFilter] = useState('pending');
  const [deposits, setDeposits] = useState<DepositRecord[]>([]);
  const [previewScreenshot, setPreviewScreenshot] = useState<string | null>(null);
  const [reviewNote, setReviewNote] = useState('');

  // Withdrawals
  const [withdrawalFilter, setWithdrawalFilter] = useState('pending');
  const [withdrawals, setWithdrawals] = useState<WithdrawalRecord[]>([]);
  const [payoutRefMap, setPayoutRefMap] = useState<Record<number, string>>({});

  // Players
  const [playerQuery, setPlayerQuery] = useState('');
  const [players, setPlayers] = useState<
    Array<{
      id: number;
      telegramId: string;
      username: string | null;
      firstName: string;
      lastName: string | null;
      status: string;
      gamesPlayed: number;
      gamesWon: number;
      availableCents: number | null;
      reservedCents: number | null;
    }>
  >([]);
  const [selectedPlayerDetail, setSelectedPlayerDetail] = useState<{
    player: {
      id: number;
      telegramId: string;
      username: string | null;
      firstName: string;
      status: string;
      gamesPlayed: number;
      gamesWon: number;
      gamesLost: number;
    };
    wallet: { availableCents: number; reservedCents: number } | null;
    transactions: Array<{
      id: number;
      reference: string;
      type: string;
      amountCents: number;
      direction: string;
      description: string;
      createdAt: string;
    }>;
    matches: Array<{
      id: number;
      matchCode: string;
      mode: string;
      entryFeeCents: number;
      status: string;
    }>;
  } | null>(null);
  const [adjustEtb, setAdjustEtb] = useState('100');
  const [adjustReason, setAdjustReason] = useState('');
  const [statusReason, setStatusReason] = useState('');

  // Matches
  const [matchFilter, setMatchFilter] = useState('all');
  const [matchesList, setMatchesList] = useState<
    Array<{
      id: number;
      matchCode: string;
      mode: string;
      maxPlayers: number;
      entryFeeCents: number;
      prizePoolCents: number;
      commissionCents: number;
      status: string;
      winnerUserId: number | null;
      createdAt: string;
    }>
  >([]);
  const [selectedMatchDetail, setSelectedMatchDetail] = useState<{
    match: { id: number; matchCode: string; status: string; prizePoolCents: number };
    players: Array<{
      userId: number;
      firstName: string;
      color: string;
      isConnected: boolean;
      entryLockedCents: number;
      entrySettled: boolean;
    }>;
    events: Array<{
      id: number;
      seq: number;
      eventType: string;
      payloadJson: Record<string, unknown>;
      createdAt: string;
    }>;
  } | null>(null);
  const [matchActionReason, setMatchActionReason] = useState('');

  // Settings
  const [paySettings, setPaySettings] = useState<AdminPaymentSettingsFull | null>(null);
  const [gameSettings, setGameSettings] = useState<GameSettingsData | null>(null);
  const [tiersInput, setTiersInput] = useState('10, 25, 50, 100, 250');

  // Audit logs
  const [auditLogs, setAuditLogs] = useState<
    Array<{
      id: number;
      action: string;
      targetType: string;
      targetId: string;
      detailsJson: Record<string, unknown>;
      ipAddress: string | null;
      createdAt: string;
      adminUsername: string;
    }>
  >([]);

  const notify = (type: 'ok' | 'err', text: string) => {
    setActionMsg({ type, text });
  };

  useEffect(() => {
    const init = async () => {
      try {
        const status = await apiRequest<{ needsBootstrap: boolean }>('/api/admin/auth/status', {
          authType: 'none',
        });
        setNeedsBootstrap(status.needsBootstrap);
        if (getAdminToken()) {
          const me = await apiRequest<{ admin: { id: number; username: string; role: string } }>(
            '/api/admin/me',
            { authType: 'admin' }
          );
          setAdminUser(me.admin);
        }
      } catch {
        setAdminToken(null);
      } finally {
        setAuthLoading(false);
      }
    };
    init();
  }, []);

  const loadSectionData = useCallback(async () => {
    if (!adminUser) return;
    try {
      if (section === 'overview') {
        const res = await apiRequest<{
          metrics: typeof metrics;
          recentAudits: typeof recentAudits;
        }>('/api/admin/overview', { authType: 'admin' });
        setMetrics(res.metrics);
        setRecentAudits(res.recentAudits);
      } else if (section === 'deposits') {
        const res = await apiRequest<{ deposits: DepositRecord[] }>(
          `/api/admin/deposits?status=${depositFilter}`,
          { authType: 'admin' }
        );
        setDeposits(res.deposits);
      } else if (section === 'withdrawals') {
        const res = await apiRequest<{ withdrawals: WithdrawalRecord[] }>(
          `/api/admin/withdrawals?status=${withdrawalFilter}`,
          { authType: 'admin' }
        );
        setWithdrawals(res.withdrawals);
      } else if (section === 'players') {
        const res = await apiRequest<{ players: typeof players }>(
          `/api/admin/players?q=${encodeURIComponent(playerQuery)}`,
          { authType: 'admin' }
        );
        setPlayers(res.players);
      } else if (section === 'matches') {
        const res = await apiRequest<{ matches: typeof matchesList }>(
          `/api/admin/matches?status=${matchFilter}`,
          { authType: 'admin' }
        );
        setMatchesList(res.matches);
      } else if (section === 'payment-settings') {
        const res = await apiRequest<{ settings: AdminPaymentSettingsFull }>(
          '/api/admin/settings/payment',
          { authType: 'admin' }
        );
        setPaySettings(res.settings);
      } else if (section === 'game-settings') {
        const res = await apiRequest<{ settings: GameSettingsData }>(
          '/api/admin/settings/game',
          { authType: 'admin' }
        );
        setGameSettings(res.settings);
        setTiersInput(res.settings.entryTiersJson.map((c) => c / 100).join(', '));
      } else if (section === 'audit-logs') {
        const res = await apiRequest<{ logs: typeof auditLogs }>('/api/admin/audit-logs', {
          authType: 'admin',
        });
        setAuditLogs(res.logs);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load admin data.');
    }
  }, [adminUser, depositFilter, matchFilter, playerQuery, section, withdrawalFilter]);

  useEffect(() => {
    loadSectionData();
  }, [loadSectionData]);

  const handleAdminAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = needsBootstrap ? '/api/admin/auth/bootstrap' : '/api/admin/auth/login';
      const body = needsBootstrap
        ? { username: loginUsername, password: loginPassword, email: loginEmail }
        : { username: loginUsername, password: loginPassword };

      const res = await apiRequest<{
        token: string;
        admin: { id: number; username: string; role: string };
      }>(endpoint, {
        method: 'POST',
        body,
        authType: 'none',
      });
      setAdminToken(res.token);
      setAdminUser(res.admin);
      setNeedsBootstrap(false);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed.');
    }
  };

  const handleReviewDeposit = async (depositId: number, action: 'approve' | 'reject') => {
    try {
      await apiRequest(`/api/admin/deposits/${depositId}/review`, {
        method: 'POST',
        body: { action, note: reviewNote || undefined },
        authType: 'admin',
      });
      setReviewNote('');
      notify('ok', `Deposit ${action === 'approve' ? 'approved and credited' : 'rejected'}.`);
      await loadSectionData();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to review deposit.');
    }
  };

  const handleReviewWithdrawal = async (
    withdrawalId: number,
    action: 'approve' | 'paid' | 'reject'
  ) => {
    try {
      await apiRequest(`/api/admin/withdrawals/${withdrawalId}/review`, {
        method: 'POST',
        body: {
          action,
          payoutReference: payoutRefMap[withdrawalId] || undefined,
        },
        authType: 'admin',
      });
      notify('ok', `Withdrawal marked as ${action}.`);
      await loadSectionData();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Withdrawal review failed.');
    }
  };

  const handleOpenPlayerDetail = async (id: number) => {
    try {
      const res = await apiRequest<NonNullable<typeof selectedPlayerDetail>>(
        `/api/admin/players/${id}`,
        { authType: 'admin' }
      );
      setSelectedPlayerDetail(res);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load player.');
    }
  };

  const handleAdjustBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlayerDetail) return;
    const deltaCents = Math.round(Number(adjustEtb) * 100);
    try {
      await apiRequest(`/api/admin/players/${selectedPlayerDetail.player.id}/adjust-balance`, {
        method: 'POST',
        body: { deltaCents, reason: adjustReason },
        authType: 'admin',
      });
      setAdjustReason('');
      notify('ok', 'Player wallet adjusted and recorded in audit log.');
      await handleOpenPlayerDetail(selectedPlayerDetail.player.id);
      await loadSectionData();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Balance adjustment failed.');
    }
  };

  const handleTogglePlayerStatus = async () => {
    if (!selectedPlayerDetail) return;
    const nextStatus =
      selectedPlayerDetail.player.status === 'active' ? 'suspended' : 'active';
    try {
      await apiRequest(`/api/admin/players/${selectedPlayerDetail.player.id}/status`, {
        method: 'POST',
        body: {
          status: nextStatus,
          reason: statusReason || `Account ${nextStatus} by admin`,
        },
        authType: 'admin',
      });
      setStatusReason('');
      notify('ok', `Player account ${nextStatus}.`);
      await handleOpenPlayerDetail(selectedPlayerDetail.player.id);
      await loadSectionData();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleOpenMatchDetail = async (matchId: number) => {
    try {
      const res = await apiRequest<NonNullable<typeof selectedMatchDetail>>(
        `/api/admin/matches/${matchId}`,
        { authType: 'admin' }
      );
      setSelectedMatchDetail(res);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to load match.');
    }
  };

  const handleCancelMatch = async (matchId: number) => {
    try {
      await apiRequest(`/api/admin/matches/${matchId}/cancel`, {
        method: 'POST',
        body: { reason: matchActionReason || 'Cancelled and refunded by admin review' },
        authType: 'admin',
      });
      setMatchActionReason('');
      notify('ok', 'Match cancelled and entry funds refunded.');
      await handleOpenMatchDetail(matchId);
      await loadSectionData();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to cancel match.');
    }
  };

  const handleDisputeMatch = async (matchId: number) => {
    try {
      await apiRequest(`/api/admin/matches/${matchId}/dispute`, {
        method: 'POST',
        body: { reason: matchActionReason || 'Flagged for dispute review' },
        authType: 'admin',
      });
      setMatchActionReason('');
      notify('ok', 'Match flagged as disputed.');
      await handleOpenMatchDetail(matchId);
      await loadSectionData();
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to flag dispute.');
    }
  };

  const handleSavePaymentSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!paySettings) return;
    try {
      const res = await apiRequest<{ settings: AdminPaymentSettingsFull }>(
        '/api/admin/settings/payment',
        { method: 'PUT', body: paySettings, authType: 'admin' }
      );
      setPaySettings(res.settings);
      notify('ok', 'Payment settings updated.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to save payment settings.');
    }
  };

  const handleSaveGameSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!gameSettings) return;
    const parsedTiers = tiersInput
      .split(',')
      .map((s) => Math.round(Number(s.trim()) * 100))
      .filter((n) => Number.isFinite(n) && n >= 0);

    if (parsedTiers.length === 0) {
      notify('err', 'Provide at least one valid numeric entry tier.');
      return;
    }

    try {
      const res = await apiRequest<{ settings: GameSettingsData }>(
        '/api/admin/settings/game',
        {
          method: 'PUT',
          body: {
            ...gameSettings,
            entryTiersJson: parsedTiers,
          },
          authType: 'admin',
        }
      );
      setGameSettings(res.settings);
      notify('ok', 'Game settings saved.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to save game settings.');
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#0B1117] flex items-center justify-center text-slate-300 text-sm">
        Loading Admin Console...
      </div>
    );
  }

  if (!adminUser) {
    return (
      <div className="min-h-screen bg-[#0B1117] text-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-[#131C26] border border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className="w-6 h-6 text-amber-400" />
              <div>
                <h1 className="text-lg font-bold text-white">
                  {needsBootstrap ? 'Claim Initial Super Admin' : 'EthioLudo Admin Sign In'}
                </h1>
                <p className="text-xs text-slate-400">
                  {needsBootstrap
                    ? 'Set the first administrator credentials for this environment.'
                    : 'Protected Operations & Treasury Console'}
                </p>
              </div>
            </div>
          </div>

          {authError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">
              {authError}
            </div>
          )}

          <form onSubmit={handleAdminAuthSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Admin Username</label>
              <input
                type="text"
                required
                value={loginUsername}
                onChange={(e) => setLoginUsername(e.target.value)}
                placeholder="admin"
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
              />
            </div>

            {needsBootstrap && (
              <div>
                <label className="block text-xs text-slate-400 mb-1">Email (Optional)</label>
                <input
                  type="email"
                  value={loginEmail}
                  onChange={(e) => setLoginEmail(e.target.value)}
                  placeholder="ops@domain.com"
                  className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
                />
              </div>
            )}

            <div>
              <label className="block text-xs text-slate-400 mb-1">
                {needsBootstrap ? 'Password (8+ characters)' : 'Password'}
              </label>
              <input
                type="password"
                required
                minLength={needsBootstrap ? 8 : 1}
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                className="w-full min-h-[44px] px-3 rounded-xl bg-slate-900 border border-slate-700 text-sm text-white"
              />
            </div>

            <button
              type="submit"
              className="w-full min-h-[46px] rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400"
            >
              {needsBootstrap ? 'Create Admin Account' : 'Sign In'}
            </button>
          </form>

          <button
            type="button"
            onClick={onBackToApp}
            className="w-full text-xs text-slate-400 hover:text-white flex items-center justify-center gap-1.5 pt-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Player Mini App</span>
          </button>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: AdminSection; label: string; Icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'overview', label: 'Overview', Icon: LayoutDashboard },
    { id: 'deposits', label: 'Deposits', Icon: ArrowDownToLine },
    { id: 'withdrawals', label: 'Withdrawals', Icon: ArrowUpFromLine },
    { id: 'players', label: 'Players', Icon: Users },
    { id: 'matches', label: 'Matches', Icon: Swords },
    { id: 'payment-settings', label: 'Payment Settings', Icon: CreditCard },
    { id: 'game-settings', label: 'Game Settings', Icon: Sliders },
    { id: 'audit-logs', label: 'Audit Logs', Icon: FileText },
  ];

  return (
    <div className="min-h-screen bg-[#0B1117] text-slate-100 flex flex-col lg:flex-row">
      {/* Sidebar Navigation */}
      <aside className="lg:w-64 bg-[#111822] border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col shrink-0">
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between">
          <div>
            <div className="text-sm font-bold text-white">EthioLudo Ops</div>
            <div className="text-xs text-slate-400 font-mono">@{adminUser.username}</div>
          </div>
          <button
            type="button"
            onClick={onBackToApp}
            className="text-xs text-amber-400 hover:text-amber-300 lg:hidden"
          >
            Player App
          </button>
        </div>

        <nav className="p-2 flex lg:flex-col gap-1 overflow-x-auto">
          {navItems.map(({ id, label, Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSection(id)}
                className={`min-h-[42px] px-3 rounded-lg text-xs sm:text-sm font-medium flex items-center gap-2.5 whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <div className="hidden lg:block mt-auto p-3 border-t border-slate-800 space-y-2">
          <button
            type="button"
            onClick={onBackToApp}
            className="w-full min-h-[40px] px-3 rounded-lg border border-slate-700 text-xs text-slate-300 hover:bg-slate-800 flex items-center justify-center gap-2"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Open Player App</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAdminToken(null);
              setAdminUser(null);
            }}
            className="w-full min-h-[40px] px-3 rounded-lg text-xs text-rose-300 hover:bg-rose-500/10 flex items-center justify-center gap-2"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 px-6 border-b border-slate-800 flex items-center justify-between bg-[#0B1117]">
          <div className="text-sm text-slate-400">
            Admin <span className="mx-1.5">/</span>{' '}
            <span className="text-white font-semibold capitalize">
              {section.replace('-', ' ')}
            </span>
          </div>
          <button
            type="button"
            onClick={loadSectionData}
            className="min-h-[36px] px-3 rounded-lg border border-slate-800 text-xs text-slate-300 hover:bg-slate-800"
          >
            Refresh
          </button>
        </header>

        <main className="p-4 sm:p-6 space-y-6 max-w-7xl w-full">
          {actionMsg && (
            <div
              className={`rounded-xl border px-4 py-3 text-xs sm:text-sm flex items-center justify-between ${
                actionMsg.type === 'ok'
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-500/10 text-rose-300'
              }`}
            >
              <span>{actionMsg.text}</span>
              <button type="button" onClick={() => setActionMsg(null)} className="text-xs">
                Dismiss
              </button>
            </div>
          )}

          {/* OVERVIEW */}
          {section === 'overview' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  { label: 'Total Registered Users', value: metrics.totalUsers },
                  { label: 'Active Players (24h)', value: metrics.activePlayers24h },
                  { label: 'Total Matches', value: metrics.totalMatches },
                  { label: 'Completed Matches', value: metrics.completedMatches },
                  { label: 'Active Matches Now', value: metrics.activeMatches },
                  { label: 'Pending Deposits', value: metrics.pendingDeposits },
                  { label: 'Pending Withdrawals', value: metrics.pendingWithdrawals },
                  {
                    label: 'Platform Commission',
                    value: `${formatEtb(metrics.totalCommissionCents)} ETB`,
                  },
                ].map((kpi) => (
                  <div
                    key={kpi.label}
                    className="rounded-xl bg-[#131C26] border border-slate-800 p-4"
                  >
                    <div className="text-xs text-slate-400">{kpi.label}</div>
                    <div className="text-xl font-bold font-mono text-white mt-1.5">
                      {kpi.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-xl bg-[#131C26] border border-slate-800 p-5">
                <h2 className="text-sm font-semibold text-white mb-3">Recent Admin Activity</h2>
                {recentAudits.length === 0 ? (
                  <p className="text-xs text-slate-400">No administrative actions logged yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-800 text-slate-400">
                        <tr>
                          <th className="py-2 pr-3">Admin</th>
                          <th className="py-2 pr-3">Action</th>
                          <th className="py-2 pr-3">Target</th>
                          <th className="py-2 text-right">Time</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {recentAudits.map((a) => (
                          <tr key={a.id}>
                            <td className="py-2.5 pr-3 font-mono text-slate-300">
                              {a.adminUsername}
                            </td>
                            <td className="py-2.5 pr-3 text-white">{a.action}</td>
                            <td className="py-2.5 pr-3 font-mono text-slate-400">
                              {a.targetType}#{a.targetId}
                            </td>
                            <td className="py-2.5 text-right font-mono text-slate-400">
                              {new Date(a.createdAt).toLocaleString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* DEPOSITS */}
          {section === 'deposits' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-1 p-1 bg-[#131C26] rounded-lg border border-slate-800">
                  {['pending', 'approved', 'rejected', 'all'].map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setDepositFilter(st)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize ${
                        depositFilter === st
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={reviewNote}
                  onChange={(e) => setReviewNote(e.target.value)}
                  placeholder="Optional decision note..."
                  className="min-h-[38px] px-3 rounded-lg bg-[#131C26] border border-slate-800 text-xs text-white w-64"
                />
              </div>

              <div className="rounded-xl bg-[#131C26] border border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="p-3">Reference</th>
                      <th className="p-3">Player</th>
                      <th className="p-3">Method / Tx Ref</th>
                      <th className="p-3 text-right">Amount</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {deposits.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-8 text-center text-slate-400">
                          No deposits matching filter.
                        </td>
                      </tr>
                    ) : (
                      deposits.map((d) => (
                        <tr key={d.id}>
                          <td className="p-3 font-mono text-slate-200">{d.reference}</td>
                          <td className="p-3">
                            <div className="text-white font-medium">{d.firstName}</div>
                            <div className="font-mono text-slate-400">
                              {d.username ? `@${d.username}` : d.telegramId}
                            </div>
                          </td>
                          <td className="p-3">
                            <div className="uppercase text-amber-400 font-semibold">{d.method}</div>
                            <div className="font-mono text-slate-300">
                              {d.transactionRef || d.voucherCode || '-'}
                            </div>
                          </td>
                          <td className="p-3 text-right font-mono font-semibold text-white">
                            {formatEtb(d.amountCents)} ETB
                          </td>
                          <td className="p-3 capitalize font-medium text-slate-300">{d.status}</td>
                          <td className="p-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              {d.screenshotData && (
                                <button
                                  type="button"
                                  onClick={() => setPreviewScreenshot(d.screenshotData!)}
                                  className="px-2.5 py-1.5 rounded-lg border border-slate-700 text-slate-200 hover:bg-slate-800 inline-flex items-center gap-1"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                  <span>Receipt</span>
                                </button>
                              )}
                              {d.status === 'pending' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleReviewDeposit(d.id, 'approve')}
                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 inline-flex items-center gap-1"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>Approve</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleReviewDeposit(d.id, 'reject')}
                                    className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-500 inline-flex items-center gap-1"
                                  >
                                    <XCircle className="w-3.5 h-3.5" />
                                    <span>Reject</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* WITHDRAWALS */}
          {section === 'withdrawals' && (
            <div className="space-y-4">
              <div className="flex items-center gap-1 p-1 bg-[#131C26] rounded-lg border border-slate-800 w-fit">
                {['pending', 'approved', 'paid', 'rejected', 'all'].map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setWithdrawalFilter(st)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize ${
                      withdrawalFilter === st
                        ? 'bg-amber-500 text-slate-950'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>

              <div className="rounded-xl bg-[#131C26] border border-slate-800 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 text-slate-400">
                    <tr>
                      <th className="p-3">Reference</th>
                      <th className="p-3">Player</th>
                      <th className="p-3">Account Details</th>
                      <th className="p-3 text-right">Amount</th>
                      <th className="p-3">Status</th>
                      <th className="p-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {withdrawals.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="p-8 text-center text-slate-400">
                          No withdrawals matching filter.
                        </td>
                      </tr>
                    ) : (
                      withdrawals.map((w) => (
                        <tr key={w.id}>
                          <td className="p-3 font-mono text-slate-200">{w.reference}</td>
                          <td className="p-3">
                            <div className="text-white">{w.firstName}</div>
                            <div className="font-mono text-slate-400">{w.telegramId}</div>
                          </td>
                          <td className="p-3">
                            <div className="uppercase text-amber-400 font-semibold">{w.method}</div>
                            <div className="text-slate-200">{w.accountName}</div>
                            <div className="font-mono text-slate-400">{w.accountNumber}</div>
                          </td>
                          <td className="p-3 text-right font-mono font-semibold text-white">
                            {formatEtb(w.amountCents)} ETB
                          </td>
                          <td className="p-3 capitalize font-medium text-slate-300">
                            {w.status}
                            {w.payoutReference && (
                              <div className="font-mono text-[11px] text-emerald-400">
                                {w.payoutReference}
                              </div>
                            )}
                          </td>
                          <td className="p-3 text-right">
                            {(w.status === 'pending' || w.status === 'approved') && (
                              <div className="inline-flex flex-wrap items-center justify-end gap-2">
                                <input
                                  type="text"
                                  value={payoutRefMap[w.id] ?? ''}
                                  onChange={(e) =>
                                    setPayoutRefMap((prev) => ({ ...prev, [w.id]: e.target.value }))
                                  }
                                  placeholder="Payout ref..."
                                  className="px-2 py-1 rounded bg-slate-900 border border-slate-700 text-xs font-mono text-white w-28"
                                />
                                {w.status === 'pending' && (
                                  <button
                                    type="button"
                                    onClick={() => handleReviewWithdrawal(w.id, 'approve')}
                                    className="px-2.5 py-1.5 rounded-lg border border-slate-600 text-slate-200 hover:bg-slate-800"
                                  >
                                    Approve
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleReviewWithdrawal(w.id, 'paid')}
                                  className="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500"
                                >
                                  Mark Paid
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReviewWithdrawal(w.id, 'reject')}
                                  className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white hover:bg-rose-500"
                                >
                                  Reject
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* PLAYERS */}
          {section === 'players' && (
            <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-5 items-start">
              <div className="space-y-4">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    loadSectionData();
                  }}
                  className="flex gap-2"
                >
                  <div className="relative flex-1">
                    <Search className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="text"
                      value={playerQuery}
                      onChange={(e) => setPlayerQuery(e.target.value)}
                      placeholder="Search by username, name, or Telegram ID..."
                      className="w-full min-h-[40px] pl-9 pr-3 rounded-lg bg-[#131C26] border border-slate-800 text-xs text-white"
                    />
                  </div>
                  <button
                    type="submit"
                    className="min-h-[40px] px-4 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs"
                  >
                    Search
                  </button>
                </form>

                <div className="rounded-xl bg-[#131C26] border border-slate-800 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="p-3">Player</th>
                        <th className="p-3 text-right">Available</th>
                        <th className="p-3 text-right">Reserved</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {players.map((p) => (
                        <tr key={p.id}>
                          <td className="p-3">
                            <div className="text-white font-medium">{p.firstName}</div>
                            <div className="font-mono text-slate-400">
                              {p.username ? `@${p.username}` : p.telegramId}
                            </div>
                          </td>
                          <td className="p-3 text-right font-mono text-emerald-400">
                            {formatEtb(p.availableCents ?? 0)}
                          </td>
                          <td className="p-3 text-right font-mono text-amber-400">
                            {formatEtb(p.reservedCents ?? 0)}
                          </td>
                          <td
                            className={`p-3 capitalize font-medium ${
                              p.status === 'active' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {p.status}
                          </td>
                          <td className="p-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleOpenPlayerDetail(p.id)}
                              className="px-2.5 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800"
                            >
                              Manage
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedPlayerDetail ? (
                <div className="rounded-xl bg-[#131C26] border border-slate-800 p-5 space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <h3 className="text-base font-semibold text-white">
                        {selectedPlayerDetail.player.firstName}
                      </h3>
                      <div className="text-xs font-mono text-slate-400">
                        TG ID {selectedPlayerDetail.player.telegramId} ·{' '}
                        {selectedPlayerDetail.player.gamesWon}W /{' '}
                        {selectedPlayerDetail.player.gamesPlayed}G
                      </div>
                    </div>
                    <span
                      className={`text-xs font-semibold capitalize ${
                        selectedPlayerDetail.player.status === 'active'
                          ? 'text-emerald-400'
                          : 'text-rose-400'
                      }`}
                    >
                      {selectedPlayerDetail.player.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded-lg bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Available</div>
                      <div className="font-mono text-base font-bold text-white mt-0.5">
                        {formatEtb(selectedPlayerDetail.wallet?.availableCents ?? 0)} ETB
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-900 border border-slate-800">
                      <div className="text-slate-400">Reserved</div>
                      <div className="font-mono text-base font-bold text-amber-400 mt-0.5">
                        {formatEtb(selectedPlayerDetail.wallet?.reservedCents ?? 0)} ETB
                      </div>
                    </div>
                  </div>

                  {/* Balance Adjustment Form */}
                  <form onSubmit={handleAdjustBalance} className="space-y-2.5 pt-2 border-t border-slate-800">
                    <div className="text-xs font-semibold text-white">
                      Adjust Virtual Balance (ETB, negative to debit)
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        step="1"
                        required
                        value={adjustEtb}
                        onChange={(e) => setAdjustEtb(e.target.value)}
                        className="min-h-[38px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs font-mono text-white"
                      />
                      <input
                        type="text"
                        required
                        value={adjustReason}
                        onChange={(e) => setAdjustReason(e.target.value)}
                        placeholder="Mandatory audit reason..."
                        className="min-h-[38px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      className="w-full min-h-[38px] rounded-lg bg-amber-500 text-slate-950 text-xs font-semibold hover:bg-amber-400"
                    >
                      Apply Audited Balance Adjustment
                    </button>
                  </form>

                  {/* Suspend / Reactivate */}
                  <div className="space-y-2 pt-2 border-t border-slate-800">
                    <input
                      type="text"
                      value={statusReason}
                      onChange={(e) => setStatusReason(e.target.value)}
                      placeholder="Reason for suspension / reactivation..."
                      className="w-full min-h-[38px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={handleTogglePlayerStatus}
                      className={`w-full min-h-[38px] rounded-lg text-xs font-semibold ${
                        selectedPlayerDetail.player.status === 'active'
                          ? 'bg-rose-600 text-white hover:bg-rose-500'
                          : 'bg-emerald-600 text-white hover:bg-emerald-500'
                      }`}
                    >
                      {selectedPlayerDetail.player.status === 'active'
                        ? 'Suspend Account'
                        : 'Reactivate Account'}
                    </button>
                  </div>

                  {/* Recent Transactions */}
                  <div className="pt-2 border-t border-slate-800">
                    <div className="text-xs font-semibold text-white mb-2">Recent Ledger</div>
                    <div className="max-h-48 overflow-y-auto divide-y divide-slate-800/70 text-xs">
                      {selectedPlayerDetail.transactions.map((tx) => (
                        <div key={tx.id} className="py-2 flex justify-between gap-2">
                          <span className="text-slate-300 truncate">{tx.description}</span>
                          <span
                            className={`font-mono shrink-0 ${
                              tx.direction === 'credit' ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {tx.direction === 'credit' ? '+' : '-'}
                            {formatEtb(tx.amountCents)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl bg-[#131C26] border border-slate-800 p-8 text-center text-xs text-slate-400">
                  Select a player from the table to inspect wallet ledger, adjust virtual credits, or manage account status.
                </div>
              )}
            </div>
          )}

          {/* MATCHES */}
          {section === 'matches' && (
            <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-5 items-start">
              <div className="space-y-4">
                <div className="flex items-center gap-1 p-1 bg-[#131C26] rounded-lg border border-slate-800 w-fit">
                  {['all', 'active', 'completed', 'disputed', 'cancelled'].map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setMatchFilter(st)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium capitalize ${
                        matchFilter === st
                          ? 'bg-amber-500 text-slate-950'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>

                <div className="rounded-xl bg-[#131C26] border border-slate-800 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 text-slate-400">
                      <tr>
                        <th className="p-3">Match</th>
                        <th className="p-3">Mode</th>
                        <th className="p-3 text-right">Prize Pool</th>
                        <th className="p-3">Status</th>
                        <th className="p-3 text-right">Inspect</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {matchesList.map((m) => (
                        <tr key={m.id}>
                          <td className="p-3 font-mono text-slate-200">{m.matchCode}</td>
                          <td className="p-3 capitalize text-slate-300">
                            {m.maxPlayers}P {m.mode}
                          </td>
                          <td className="p-3 text-right font-mono text-white">
                            {formatEtb(m.prizePoolCents)} ETB
                          </td>
                          <td className="p-3 capitalize text-amber-400">{m.status}</td>
                          <td className="p-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleOpenMatchDetail(m.id)}
                              className="px-2.5 py-1 rounded border border-slate-700 text-slate-200 hover:bg-slate-800"
                            >
                              Events
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedMatchDetail ? (
                <div className="rounded-xl bg-[#131C26] border border-slate-800 p-5 space-y-4">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                    <div>
                      <div className="font-mono text-sm font-bold text-white">
                        {selectedMatchDetail.match.matchCode}
                      </div>
                      <div className="text-xs text-slate-400 capitalize">
                        Status: {selectedMatchDetail.match.status} · Prize:{' '}
                        {formatEtb(selectedMatchDetail.match.prizePoolCents)} ETB
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5 text-xs">
                    {selectedMatchDetail.players.map((p) => (
                      <div key={p.userId} className="flex justify-between text-slate-300">
                        <span>
                          {p.firstName} ({p.color})
                        </span>
                        <span className="font-mono">
                          Locked {formatEtb(p.entryLockedCents)} ·{' '}
                          {p.entrySettled ? 'Settled' : 'Locked'}
                        </span>
                      </div>
                    ))}
                  </div>

                  {(selectedMatchDetail.match.status === 'active' ||
                    selectedMatchDetail.match.status === 'disputed') && (
                    <div className="space-y-2 pt-2 border-t border-slate-800">
                      <input
                        type="text"
                        value={matchActionReason}
                        onChange={(e) => setMatchActionReason(e.target.value)}
                        placeholder="Mandatory dispute or refund reason..."
                        className="w-full min-h-[38px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-xs text-white"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => handleDisputeMatch(selectedMatchDetail.match.id)}
                          className="min-h-[38px] rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-300 text-xs font-semibold flex items-center justify-center gap-1"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>Flag Disputed</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCancelMatch(selectedMatchDetail.match.id)}
                          className="min-h-[38px] rounded-lg bg-rose-600 text-white text-xs font-semibold hover:bg-rose-500"
                        >
                          Cancel & Refund
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="pt-2 border-t border-slate-800">
                    <div className="text-xs font-semibold text-white mb-2">
                      Recorded Server Events ({selectedMatchDetail.events.length})
                    </div>
                    <div className="max-h-64 overflow-y-auto space-y-1.5 text-xs font-mono">
                      {selectedMatchDetail.events.map((ev) => (
                        <div
                          key={ev.id}
                          className="p-2 rounded bg-slate-900/80 border border-slate-800 text-slate-300"
                        >
                          <span className="text-amber-400">#{ev.seq}</span> {ev.eventType}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl bg-[#131C26] border border-slate-800 p-8 text-center text-xs text-slate-400">
                  Select any match to inspect recorded game events or resolve disputes.
                </div>
              )}
            </div>
          )}

          {/* PAYMENT SETTINGS */}
          {section === 'payment-settings' && paySettings && (
            <form
              onSubmit={handleSavePaymentSettings}
              className="rounded-xl bg-[#131C26] border border-slate-800 p-6 max-w-3xl space-y-5"
            >
              <h2 className="text-base font-semibold text-white">
                Treasury & Payment Configuration
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Telebirr Recipient Number
                  </label>
                  <input
                    type="text"
                    required
                    value={paySettings.telebirrNumber}
                    onChange={(e) =>
                      setPaySettings({ ...paySettings, telebirrNumber: e.target.value })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Telebirr Account Name</label>
                  <input
                    type="text"
                    required
                    value={paySettings.telebirrName}
                    onChange={(e) =>
                      setPaySettings({ ...paySettings, telebirrName: e.target.value })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    CBE Birr Recipient Number
                  </label>
                  <input
                    type="text"
                    required
                    value={paySettings.cbeBirrNumber}
                    onChange={(e) =>
                      setPaySettings({ ...paySettings, cbeBirrNumber: e.target.value })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">CBE Birr Account Name</label>
                  <input
                    type="text"
                    required
                    value={paySettings.cbeBirrName}
                    onChange={(e) =>
                      setPaySettings({ ...paySettings, cbeBirrName: e.target.value })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Min Deposit (ETB)</label>
                  <input
                    type="number"
                    value={paySettings.minDepositCents / 100}
                    onChange={(e) =>
                      setPaySettings({
                        ...paySettings,
                        minDepositCents: Math.round(Number(e.target.value) * 100),
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">Min Withdrawal (ETB)</label>
                  <input
                    type="number"
                    value={paySettings.minWithdrawalCents / 100}
                    onChange={(e) =>
                      setPaySettings({
                        ...paySettings,
                        minWithdrawalCents: Math.round(Number(e.target.value) * 100),
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-slate-400 mb-1">Payment Instructions</label>
                <textarea
                  rows={3}
                  value={paySettings.paymentInstructions}
                  onChange={(e) =>
                    setPaySettings({ ...paySettings, paymentInstructions: e.target.value })
                  }
                  className="w-full p-3 rounded-lg bg-slate-900 border border-slate-700 text-sm text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {[
                  { key: 'depositsEnabled', label: 'Enable Deposit Requests' },
                  { key: 'withdrawalsEnabled', label: 'Enable Withdrawal Requests' },
                  { key: 'voucherEnabled', label: 'Enable Voucher Deposits' },
                  {
                    key: 'realMoneyEnabled',
                    label: 'Enable Real-Money Cash Payouts (Requires Regulatory Approval)',
                  },
                ].map((toggle) => (
                  <label
                    key={toggle.key}
                    className="flex items-center gap-2.5 p-3 rounded-lg bg-slate-900 border border-slate-800 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(
                        paySettings[toggle.key as keyof AdminPaymentSettingsFull]
                      )}
                      onChange={(e) =>
                        setPaySettings({
                          ...paySettings,
                          [toggle.key]: e.target.checked,
                        })
                      }
                      className="accent-amber-500 w-4 h-4"
                    />
                    <span className="text-slate-200">{toggle.label}</span>
                  </label>
                ))}
              </div>

              <button
                type="submit"
                className="min-h-[44px] px-6 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400"
              >
                Save Payment Settings
              </button>
            </form>
          )}

          {/* GAME SETTINGS */}
          {section === 'game-settings' && gameSettings && (
            <form
              onSubmit={handleSaveGameSettings}
              className="rounded-xl bg-[#131C26] border border-slate-800 p-6 max-w-3xl space-y-5"
            >
              <h2 className="text-base font-semibold text-white">
                Matchmaking & Ludo Rules Configuration
              </h2>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-xs text-slate-400 mb-1">
                    Entry-Fee Tiers (ETB, comma-separated)
                  </label>
                  <input
                    type="text"
                    required
                    value={tiersInput}
                    onChange={(e) => setTiersInput(e.target.value)}
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Platform Commission (%)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={40}
                    value={gameSettings.commissionPercent}
                    onChange={(e) =>
                      setGameSettings({
                        ...gameSettings,
                        commissionPercent: Number(e.target.value),
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Turn Timeout (Seconds)
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={120}
                    value={gameSettings.turnTimeoutSeconds}
                    onChange={(e) =>
                      setGameSettings({
                        ...gameSettings,
                        turnTimeoutSeconds: Number(e.target.value),
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Reconnect Grace Window (Seconds)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={300}
                    value={gameSettings.reconnectGraceSeconds}
                    onChange={(e) =>
                      setGameSettings({
                        ...gameSettings,
                        reconnectGraceSeconds: Number(e.target.value),
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-400 mb-1">
                    Max Concurrent Players
                  </label>
                  <input
                    type="number"
                    min={10}
                    max={10000}
                    value={gameSettings.maxConcurrentPlayers}
                    onChange={(e) =>
                      setGameSettings({
                        ...gameSettings,
                        maxConcurrentPlayers: Number(e.target.value),
                      })
                    }
                    className="w-full min-h-[42px] px-3 rounded-lg bg-slate-900 border border-slate-700 text-sm font-mono text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <label className="flex items-center gap-2.5 p-3 rounded-lg bg-slate-900 border border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gameSettings.twoPlayerEnabled}
                    onChange={(e) =>
                      setGameSettings({
                        ...gameSettings,
                        twoPlayerEnabled: e.target.checked,
                      })
                    }
                    className="accent-amber-500 w-4 h-4"
                  />
                  <span>Enable 2-Player Matches</span>
                </label>
                <label className="flex items-center gap-2.5 p-3 rounded-lg bg-slate-900 border border-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={gameSettings.fourPlayerEnabled}
                    onChange={(e) =>
                      setGameSettings({
                        ...gameSettings,
                        fourPlayerEnabled: e.target.checked,
                      })
                    }
                    className="accent-amber-500 w-4 h-4"
                  />
                  <span>Enable 4-Player Matches</span>
                </label>
              </div>

              <button
                type="submit"
                className="min-h-[44px] px-6 rounded-xl bg-amber-500 text-slate-950 font-semibold text-sm hover:bg-amber-400"
              >
                Save Game Settings
              </button>
            </form>
          )}

          {/* AUDIT LOGS */}
          {section === 'audit-logs' && (
            <div className="rounded-xl bg-[#131C26] border border-slate-800 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 text-slate-400">
                  <tr>
                    <th className="p-3">Time</th>
                    <th className="p-3">Admin</th>
                    <th className="p-3">Action</th>
                    <th className="p-3">Target</th>
                    <th className="p-3">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="p-3 font-mono text-slate-400 whitespace-nowrap">
                        {new Date(log.createdAt).toLocaleString()}
                      </td>
                      <td className="p-3 font-mono text-white">{log.adminUsername}</td>
                      <td className="p-3 text-amber-400 font-medium">{log.action}</td>
                      <td className="p-3 font-mono text-slate-300">
                        {log.targetType}#{log.targetId}
                      </td>
                      <td className="p-3 font-mono text-slate-400 max-w-xs truncate">
                        {JSON.stringify(log.detailsJson)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </main>
      </div>

      {/* Screenshot Inspection Modal */}
      {previewScreenshot && (
        <div
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
          onClick={() => setPreviewScreenshot(null)}
        >
          <div
            className="max-w-lg w-full rounded-2xl bg-[#131C26] border border-slate-700 p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-white">Payment Screenshot</span>
              <button
                type="button"
                onClick={() => setPreviewScreenshot(null)}
                className="text-xs text-slate-400 hover:text-white"
              >
                Close
              </button>
            </div>
            <img
              src={previewScreenshot}
              alt="Customer payment receipt"
              className="w-full max-h-[70vh] object-contain rounded-xl bg-slate-950"
            />
          </div>
        </div>
      )}
    </div>
  );
};
