import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActionOutcome } from "@/components/action-outcome";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  api,
  roundOdds2,
  type ClientMatch,
  type ClientPrediction,
  type ClientUser,
  type MatchSource,
  type OddsChangePolicy,
  type OddsChangedLegDetail,
  type PaymentProvider,
} from "@/lib/api";
import { useComboStore } from "@/lib/combo-store";
import { DEFAULT_BETTING_LIMITS, limitsForCurrency, validateBettingLimits, type BettingLimits } from "@/lib/betting-limits-shared";
import { API_BASE_URL } from "@/lib/http";
import {
  detectCountryFromDevice,
  getCountryConfig,
  getCurrencyConfig,
  getOfficialCurrencyForCountry,
  isValidCountryCode,
  normalizeCountryCode,
  normalizeCurrencyCode,
  roundEurPivot,
  type CountryConfig,
  type CurrencyCode,
  type CurrencyConfig,
} from "@/lib/countries";
import { setActiveDisplayCurrency } from "@/lib/format";
import { mergeUserPreferences } from "@/lib/user-preferences";
import { usePathname } from "@/lib/router";
import {
  clearPrivateEntityCaches,
  getCachedMatchesList,
  getCachedPredictionsList,
  hydrateEntityCacheFromDisk,
  seedPredictionsSnapshot,
} from "@/lib/entity-cache";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getMemoryAuthToken,
  hydrateAuthToken,
  onUnauthorizedResponse,
} from "@/lib/http";
import {
  forceRefreshMobileMatchesFeed,
  MobilePartyRealtimeBridge,
  useMobileMatchesSlimQuery,
} from "@/lib/party-realtime";
import { mobileQueryKeys } from "@/lib/query-client";
import { triggerHaptic } from "@/theme/tokens";

export interface BetTarget {
  match: ClientMatch;
  selection: string;
  odds: number;
  label: string;
  market: string;
  marketLabel: string;
}

export type BetModalTarget = BetTarget;

export interface ComboSelection {
  uid: string; // "sport-12" ou "pred-5" (1 seule par événement, identique à Next.js)
  kind: "sport" | "prediction";
  matchId?: number;
  matchSource?: MatchSource;
  questionId?: number;
  title: string;
  homeTeam?: string;
  awayTeam?: string;
  homeLogo?: string | null;
  awayLogo?: string | null;
  league: string;
  market: string;
  selection: string;
  selectionLabel: string;
  odds: number;
  startsAt?: string | null;
  isLive?: boolean;
}

export type ComboSlipLeg = ComboSelection;

export type ComboToggleResult =
  | "added"
  | "removed"
  | "replaced"
  | "full"
  | "source_conflict";

export interface ToastItem {
  id: string;
  kind: "success" | "error" | "info" | "win";
  title: string;
  description?: string;
  subtitle?: string;
}

interface AppContextValue {
  authReady: boolean;
  sessionRestoring: boolean;
  user: ClientUser | null;
  balance: number;
  countryCode: string;
  currency: CurrencyCode;
  countryConfig: CountryConfig;
  currencyConfig: CurrencyConfig;
  bettingLimits: BettingLimits;
  bettingLimitsReady: boolean;
  maxPayoutEur: number;
  setGuestCountryCode: (code: string) => void;
  setBalance: (b: number) => void;
  applyUser: (u: ClientUser | null) => void;
  pendingCount: number;
  setPendingCount: (n: number) => void;
  betsVersion: number;
  bumpBets: () => void;
  feedMatches: ClientMatch[] | null;
  setFeedMatches: (list: ClientMatch[]) => void;
  refreshFeedMatches: (force?: boolean) => Promise<void>;
  refreshPulseNow: () => Promise<void>;
  oddsPolicy: OddsChangePolicy;
  setOddsPolicy: (p: OddsChangePolicy) => void;
  dataSaverMode: boolean;
  setDataSaverMode: (v: boolean) => void;
  dataSaverEnabled: boolean;
  setDataSaverEnabled: (v: boolean) => void;
  adminPendingFinance: number;
  setAdminPendingFinance: (n: number) => void;
  oddsFormat: "decimal" | "fractional";
  soundEnabled: boolean;
  hapticsEnabled: boolean;
  paymentProviders: PaymentProvider[];
  target: BetTarget | null;
  openBet: (target: BetTarget) => void;
  closeBet: () => void;
  marketMatch: ClientMatch | null;
  openMarkets: (match: ClientMatch) => void;
  closeMarkets: () => void;
  rechargeOpen: boolean;
  openRecharge: () => void;
  closeRecharge: () => void;
  toast: (t: Omit<ToastItem, "id">) => void;
}

const POLICY_STORAGE_KEY = "pulse_odds_change_policy_v1";
const DATASAVER_STORAGE_KEY = "pulse_android_datasaver_v1";
const USER_STORAGE_KEY = "pulse_cached_user_v1";
const GUEST_COUNTRY_STORAGE_KEY = "pulse_guest_country_v1";

const AppContext = createContext<AppContextValue | null>(null);

function MobileBackgroundQueries({
  authReady,
  dataSaverMode,
  user,
  pendingCount,
  betsVersion,
  setFeedMatches,
  setBalance,
  setPendingCount,
}: {
  authReady: boolean;
  dataSaverMode: boolean;
  user: ClientUser | null;
  pendingCount: number;
  betsVersion: number;
  setFeedMatches: (list: ClientMatch[]) => void;
  setBalance: (b: number) => void;
  setPendingCount: (n: number) => void;
}) {
  const matchesQuery = useMobileMatchesSlimQuery({
    enabled: authReady,
    dataSaver: dataSaverMode,
    baseIntervalMs: 3_500,
  });

  useEffect(() => {
    if (matchesQuery.data?.matches) {
      setFeedMatches(matchesQuery.data.matches);
    }
  }, [matchesQuery.data, setFeedMatches]);

  const pulseActiveMs = Math.round(5_000 * (dataSaverMode ? 2.2 : 1));
  const pulseIdleMs = Math.round(15_000 * (dataSaverMode ? 2.2 : 1));
  const isLoggedInPlayer = authReady && Boolean(user) && user?.role !== "admin";

  const pulseQuery = useQuery({
    queryKey: [...mobileQueryKeys.userPulse(user?.id), betsVersion],
    queryFn: () => api.pulse(),
    enabled: isLoggedInPlayer,
    staleTime: 1_500,
    refetchInterval: !isLoggedInPlayer
      ? false
      : pendingCount > 0
        ? pulseActiveMs
        : pulseIdleMs,
    refetchIntervalInBackground: false,
  });

  useEffect(() => {
    const res = pulseQuery.data;
    if (!res || !user) return;
    if (typeof res.balance === "number") {
      setBalance(res.balance);
    }
    setPendingCount(res.pendingCount ?? 0);
  }, [pulseQuery.data, setBalance, setPendingCount, user]);

  return null;
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const [authReady, setAuthReady] = useState(false);
  const [sessionRestoring, setSessionRestoring] = useState(false);
  const [user, setUser] = useState<ClientUser | null>(null);
  const [balance, setBalanceState] = useState<number>(0);
  const [guestCountryCode, setGuestCountryCodeState] = useState<string>(() =>
    detectCountryFromDevice()
  );
  const guestCountryManualRef = useRef(false);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [betsVersion, setBetsVersion] = useState<number>(0);
  const [feedMatches, setFeedMatchesState] = useState<ClientMatch[] | null>(() =>
    getCachedMatchesList()
  );
  // Coupon combiné : store Zustand dédié (sélecteurs → seuls les composants
  // qui lisent le coupon se re-rendent, cf. @/lib/combo-store).
  const comboLegsCount = useComboStore((s) => s.legs.length);
  const comboOpen = useComboStore((s) => s.open);
  const [comboQuickMode, setComboQuickMode] = useState(false);
  // Mode par défaut : aucun écran de confirmation de cote. Sur du live, les
  // cotes bougent toutes les secondes ; le joueur peut revenir au mode strict
  // depuis le bandeau « cote modifiée » ou les réglages.
  const [oddsPolicy, setOddsPolicyState] =
    useState<OddsChangePolicy>("accept_all");
  const [dataSaverMode, setDataSaverState] = useState<boolean>(false);
  const [adminPendingFinance, setAdminPendingFinance] = useState<number>(0);
  const [paymentProviders, setPaymentProviders] = useState<PaymentProvider[]>([]);

  const [target, setTarget] = useState<BetTarget | null>(null);
  const [marketMatch, setMarketMatch] = useState<ClientMatch | null>(null);
  const [rechargeOpen, setRechargeOpen] = useState(false);

  const hapticsEnabled = user?.haptics ?? true;
  // Alimente le store combo avec la préférence haptique.
  useEffect(() => {
    useComboStore.getState().setHaptics(hapticsEnabled);
  }, [hapticsEnabled]);
  const soundEnabled = user?.sound ?? true;
  const oddsFormat = user?.oddsFormat ?? "decimal";

  const setGuestCountryCode = useCallback((raw: string) => {
    const clean = normalizeCountryCode(raw);
    guestCountryManualRef.current = true;
    setGuestCountryCodeState(clean);
    void AsyncStorage.setItem(GUEST_COUNTRY_STORAGE_KEY, clean).catch(() => {});
  }, []);

  const countryCode = useMemo(
    () =>
      user
        ? normalizeCountryCode(user.countryCode)
        : normalizeCountryCode(guestCountryCode),
    [user, guestCountryCode]
  );

  const currency = useMemo<CurrencyCode>(
    () =>
      user
        ? normalizeCurrencyCode(
            user.currency,
            getOfficialCurrencyForCountry(countryCode)
          )
        : getOfficialCurrencyForCountry(countryCode),
    [user, countryCode]
  );

  const countryConfig = useMemo(
    () => getCountryConfig(countryCode),
    [countryCode]
  );
  const limitsQuery = useQuery({
    queryKey: ["betting-limits"],
    queryFn: async () => {
      const response = await fetch(`${API_BASE_URL}/api/betting-limits`, { cache: "no-store" });
      if (!response.ok) throw new Error("Limites indisponibles");
      const value = validateBettingLimits(await response.json());
      if (!value) throw new Error("Limites invalides");
      return value;
    },
    refetchInterval: 30_000,
    staleTime: 10_000,
  });
  const bettingLimits = limitsQuery.data ?? DEFAULT_BETTING_LIMITS;
  const bettingLimitsReady = Boolean(limitsQuery.data) && !limitsQuery.isError;
  // Alimente le store combo avec les limites de mise.
  useEffect(() => {
    useComboStore.getState().setMaxLegs(bettingLimits.maxComboLegs);
  }, [bettingLimits.maxComboLegs]);
  const maxPayoutEur = limitsForCurrency(bettingLimits, currency).maxPayoutEur;
  const currencyConfig = useMemo(() => {
    const base = getCurrencyConfig(currency);
    const limits = limitsForCurrency(bettingLimits, currency);
    return { ...base, minStakeLocal: limits.minLocal, maxComboStakeLocal: limits.maxLocal, maxPredictionStakeLocal: limits.maxLocal };
  }, [currency, bettingLimits]);

  const isAdminPath = pathname === "/admin" || pathname.startsWith("/admin/");
  setActiveDisplayCurrency(isAdminPath ? "EUR" : currency);
  useEffect(() => {
    setActiveDisplayCurrency(isAdminPath ? "EUR" : currency);
  }, [isAdminPath, currency]);

  const [outcome, setOutcome] = useState<Omit<ToastItem, "id"> | null>(null);
  const toast = useCallback((t: Omit<ToastItem, "id">) => {
    if (t.kind === "info" || /ajouté au coupon|sélection remplacée dans le coupon/i.test(t.title)) return;
    setOutcome(t);
  }, []);

  const setBalance = useCallback((b: number) => {
    if (Number.isFinite(b)) {
      const clean = roundEurPivot(b);
      setBalanceState((prev) => (Math.abs(prev - clean) < 1e-6 ? prev : clean));
      setUser((prev) => {
        if (!prev) return prev;
        if (Math.abs(prev.balance - clean) < 1e-6) return prev;
        const updated = { ...prev, balance: clean };
        return updated;
      });
    }
  }, []);

  const bumpBets = useCallback(() => {
    setBetsVersion((v) => v + 1);
    void queryClient.invalidateQueries({ queryKey: ["pulse"] });
    void queryClient.invalidateQueries({ queryKey: ["bets"] });
    void queryClient.invalidateQueries({ queryKey: ["predictions", "my-bets"] });
  }, [queryClient]);

  const applyUser = useCallback((u: ClientUser | null) => {
    setUser(u);
    if (u) {
      setSessionRestoring(false);
      setBalanceState(roundEurPivot(u.balance));
    } else {
      setSessionRestoring(false);
      setBalanceState(0);
      setPendingCount(0);
      clearPrivateEntityCaches();
      void AsyncStorage.removeItem(USER_STORAGE_KEY).catch(() => {});
    }
  }, []);

  const setFeedMatches = useCallback((list: ClientMatch[]) => {
    setFeedMatchesState(list);
    // Synchronise les cotes live du coupon dans le même lot (store Zustand).
    useComboStore.getState().syncLiveOddsFromFeed(list);
  }, []);

  useEffect(() => {
    let mounted = true;
    let restoreRetryTimer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribeUnauth = onUnauthorizedResponse(() => {
      if (mounted) applyUser(null);
    });

    (async () => {
      void AsyncStorage.removeItem(USER_STORAGE_KEY).catch(() => {});
      const withStorageTimeout = <T,>(p: Promise<T>, fallback: T): Promise<T> =>
        Promise.race([
          p,
          new Promise<T>((resolve) => setTimeout(() => resolve(fallback), 2_500)),
        ]);

      const [token] = await Promise.all([
        hydrateAuthToken(),
        withStorageTimeout(hydrateEntityCacheFromDisk(), undefined),
        withStorageTimeout(
          (async () => {
            try {
              const [rawPolicy, rawSaver, rawGuestCountry] =
                await Promise.all([
                  AsyncStorage.getItem(POLICY_STORAGE_KEY),
                  AsyncStorage.getItem(DATASAVER_STORAGE_KEY),
                  AsyncStorage.getItem(GUEST_COUNTRY_STORAGE_KEY),
                ]);
              if (
                mounted &&
                rawGuestCountry &&
                isValidCountryCode(rawGuestCountry)
              ) {
                guestCountryManualRef.current = true;
                setGuestCountryCodeState(rawGuestCountry.trim().toUpperCase());
              } else if (mounted) {
                void api.auth
                  .geo()
                  .then((g) => {
                    if (
                      mounted &&
                      !guestCountryManualRef.current &&
                      g.detected &&
                      g.countryCode &&
                      isValidCountryCode(g.countryCode)
                    ) {
                      setGuestCountryCodeState(g.countryCode);
                    }
                  })
                  .catch(() => {});
              }
              if (mounted) {
                // Restauration du coupon déléguée au store (persistance identique).
                await useComboStore.getState().hydrate();
              }
              if (
                mounted &&
                (rawPolicy === "accept_all" ||
                  rawPolicy === "accept_higher" ||
                  rawPolicy === "confirm_all")
              ) {
                // Migration : ceux qui acceptaient déjà les hausses passent au
                // mode « tout accepter » (plus aucune interruption).
                const restoredPolicy: OddsChangePolicy =
                  rawPolicy === "accept_higher" ? "accept_all" : rawPolicy;
                setOddsPolicyState(restoredPolicy);
                if (restoredPolicy !== rawPolicy) {
                  void AsyncStorage.setItem(
                    POLICY_STORAGE_KEY,
                    restoredPolicy
                  ).catch(() => {});
                }
              }
              if (mounted && rawSaver === "1") {
                setDataSaverState(true);
              }
            } catch {
              /* ignore */
            }
          })(),
          undefined
        ),
      ]);

      if (mounted) {
        const diskMatches = getCachedMatchesList();
        if (diskMatches && diskMatches.length > 0) {
          setFeedMatchesState(diskMatches);
          queryClient.setQueryData(mobileQueryKeys.matchesSlim, {
            matches: diskMatches,
          });
        }
      }

      if (token) {
        // Le solde ne doit pas être restauré depuis le disque.
        if (mounted) setSessionRestoring(true);

        const runNetworkBootstrap = async () => {
          try {
            const boot = await api.mobileBootstrap();
            const merged = boot.user
              ? await mergeUserPreferences(boot.user)
              : { user: null, drift: null };
            if (mounted) {
              applyUser(merged.user);
              if (merged.drift) void api.patchSettings(merged.drift).catch(() => undefined);
              setPendingCount(boot.pendingCount ?? 0);
              if (Array.isArray(boot.providers)) {
                setPaymentProviders(boot.providers);
              }
              const existingPreds = getCachedPredictionsList();
              if (existingPreds && boot.myPredictionBets) {
                seedPredictionsSnapshot(
                  existingPreds.map((q) => ({
                    ...q,
                    myBet: boot.myPredictionBets[q.id] ?? q.myBet ?? null,
                  })),
                  false
                );
              }
            }
          } catch {
            try {
              const me = await api.auth.me();
              if (mounted) applyUser(me.user);
            } catch {
              if (mounted && getMemoryAuthToken()) {
                const retryAuth = async () => {
                  if (!mounted || !getMemoryAuthToken()) {
                    if (mounted) setSessionRestoring(false);
                    return;
                  }
                  try {
                    const me = await api.auth.me();
                    if (mounted) applyUser(me.user);
                  } catch {
                    if (mounted && getMemoryAuthToken()) {
                      restoreRetryTimer = setTimeout(
                        () => void retryAuth(),
                        2_000
                      );
                    } else if (mounted) {
                      setSessionRestoring(false);
                    }
                  }
                };
                restoreRetryTimer = setTimeout(() => void retryAuth(), 1_500);
              }
            }
          }
        };

        await Promise.race([
          runNetworkBootstrap(),
          new Promise<void>((resolve) => setTimeout(resolve, 2_800)),
        ]);
      }


      if (mounted) setAuthReady(true);
    })();

    return () => {
      mounted = false;
      if (restoreRetryTimer) clearTimeout(restoreRetryTimer);
      unsubscribeUnauth();
    };
  }, [applyUser, queryClient]);

  const refreshFeedMatches = useCallback(
    async (force = false) => {
      try {
        if (force) {
          const res = await forceRefreshMobileMatchesFeed(queryClient);
          setFeedMatches(res.matches);
          return;
        }
        const res = await queryClient.fetchQuery({
          queryKey: mobileQueryKeys.matchesSlim,
          queryFn: () => api.matchesSlim(),
          staleTime: 0,
        });
        setFeedMatches(res.matches);
      } catch {
        /* conserve l'affichage */
      }
    },
    [queryClient, setFeedMatches]
  );

  const refreshPulseNow = useCallback(async () => {
    if (!user) return;
    try {
      const fresh = await api.pulse({ forceRefresh: true });
      queryClient.setQueryData(
        [...mobileQueryKeys.userPulse(user.id), betsVersion],
        fresh
      );
      if (typeof fresh.balance === "number") setBalance(fresh.balance);
      setPendingCount(fresh.pendingCount ?? 0);
    } catch {
      /* silencieux */
    }
  }, [betsVersion, queryClient, setBalance, user]);

  const setOddsPolicy = useCallback((p: OddsChangePolicy) => {
    setOddsPolicyState(p);
    void AsyncStorage.setItem(POLICY_STORAGE_KEY, p).catch(() => {});
  }, []);

  const setDataSaverMode = useCallback((v: boolean) => {
    setDataSaverState(v);
    void AsyncStorage.setItem(DATASAVER_STORAGE_KEY, v ? "1" : "0").catch(
      () => {}
    );
  }, []);

  const openBet = useCallback(
    (nextTarget: BetTarget) => {
      triggerHaptic("light", hapticsEnabled);
      setTarget(nextTarget);
    },
    [hapticsEnabled]
  );
  const closeBet = useCallback(() => setTarget(null), []);

  const openMarkets = useCallback(
    (match: ClientMatch) => {
      triggerHaptic("light", hapticsEnabled);
      setMarketMatch(match);
    },
    [hapticsEnabled]
  );
  const closeMarkets = useCallback(() => setMarketMatch(null), []);

  const openRecharge = useCallback(() => {
    triggerHaptic("light", hapticsEnabled);
    setRechargeOpen(true);
    if (paymentProviders.length === 0) {
      void api.payments
        .providers()
        .then((r) => setPaymentProviders(r.providers))
        .catch(() => {});
    }
  }, [hapticsEnabled, paymentProviders.length]);
  const closeRecharge = useCallback(() => setRechargeOpen(false), []);

  const value = useMemo<AppContextValue>(
    () => ({
      authReady,
      sessionRestoring,
      user,
      balance,
      countryCode,
      currency,
      countryConfig,
      currencyConfig,
      bettingLimits,
      bettingLimitsReady,
      maxPayoutEur,
      setGuestCountryCode,
      setBalance,
      applyUser,
      pendingCount,
      setPendingCount,
      betsVersion,
      bumpBets,
      feedMatches,
      setFeedMatches,
      refreshFeedMatches,
      refreshPulseNow,
      oddsPolicy,
      setOddsPolicy,
      dataSaverMode,
      setDataSaverMode,
      dataSaverEnabled: dataSaverMode,
      setDataSaverEnabled: setDataSaverMode,
      adminPendingFinance,
      setAdminPendingFinance,
      oddsFormat,
      soundEnabled,
      hapticsEnabled,
      paymentProviders,
      target,
      openBet,
      closeBet,
      marketMatch,
      openMarkets,
      closeMarkets,
      rechargeOpen,
      openRecharge,
      closeRecharge,
      toast,
    }),
    [
      applyUser,
      authReady,
      sessionRestoring,
      balance,
      countryCode,
      currency,
      countryConfig,
      currencyConfig,
      bettingLimits,
      bettingLimitsReady,
      maxPayoutEur,
      setGuestCountryCode,
      betsVersion,
      bumpBets,
      closeBet,
      closeMarkets,
      closeRecharge,
      comboQuickMode,
      adminPendingFinance,
      dataSaverMode,
      feedMatches,
      hapticsEnabled,
      marketMatch,
      oddsFormat,
      oddsPolicy,
      openBet,
      openMarkets,
      openRecharge,
      paymentProviders,
      pendingCount,
      rechargeOpen,
      refreshFeedMatches,
      refreshPulseNow,
      setBalance,
      setDataSaverMode,
      setFeedMatches,
      setOddsPolicy,
      soundEnabled,
      target,
      toast,
      user,
    ]
  );

  return (
    <AppContext.Provider value={value}>
      <MobilePartyRealtimeBridge
        userId={user?.id ?? null}
        enabled={authReady && user?.role !== "admin"}
        onMatchesUpdated={setFeedMatches}
      >
        <MobileBackgroundQueries
          authReady={authReady}
          dataSaverMode={dataSaverMode}
          user={user}
          pendingCount={pendingCount}
          betsVersion={betsVersion}
          setFeedMatches={setFeedMatches}
          setBalance={setBalance}
          setPendingCount={setPendingCount}
        />
        {children}
        {outcome && outcome.kind !== "info" && <ActionOutcome kind={outcome.kind === "error" ? "error" : "success"} title={outcome.title} description={outcome.description ?? outcome.subtitle} onClose={() => setOutcome(null)} />}
      </MobilePartyRealtimeBridge>
    </AppContext.Provider>
  );
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used inside AppProvider");
  }
  return ctx;
}
