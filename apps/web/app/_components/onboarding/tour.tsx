"use client";
/**
 * Rondleiding bij het eerste gebruik: spotlight op een element plus een uitlegkaart, of alleen een kaart in het midden
 * als het element er niet is. Drie delen (Panel, Beheer en Server), elk met een eigen versie; wat de gebruiker gezien heeft
 * staat per gebruiker in de database (`account.tours`), zodat hij op een ander apparaat niet terugkomt.
 *
 * Start vanzelf als er ongeziene stappen zijn, niet op de inlog- of setuppagina en niet als er al een dialoog open is.
 * Het deel Server start op de console van een server (de eerste keer dat iemand een server opent) en toont alleen de
 * stappen die bij die server en de rechten van de gebruiker passen.
 * Opnieuw starten: `startTour()` (accountpagina, commandopalet).
 *
 * Toegankelijkheid: de kaart is een modale dialoog (focus erin en gevangen, terug naar het vorige element bij sluiten);
 * Esc slaat over, ← en → bladeren.
 */
import type { Me, TourId, TourStatus } from "@panel/api";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { trpc } from "@/lib/trpc";
import { cn } from "@/lib/utils";
import { Button } from "@/app/_components/ui/button";
import { isAdminPath } from "@/app/_components/nav-items";
import { useT } from "@/app/_lib/i18n";
import { adminServerUuidFromPath } from "@/app/_components/admin/server-sections";
import { serverUuidFromPath, useServerTabs } from "@/app/_components/server/server-tabs";
import { findTarget, isTourBlockedPath, modalOpen, pendingSteps, tourVersion, type ServerTourContext, type TourStep } from "./tour-steps";

const EVENT = "panel:tour";
/** Vangnet in deze browser als het opslaan mislukt (offline): niet meteen opnieuw tonen. De database is leidend. */
const LOCAL_KEY = (userId: number, tour: TourId) => `panel.tour.${userId}.${tour}`;

/** Start een deel van de rondleiding opnieuw (alle stappen). */
export function startTour(tour: TourId = "user"): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { tour } }));
}

const readLocal = (userId: number, tour: TourId): number => {
  try {
    return Number(localStorage.getItem(LOCAL_KEY(userId, tour)) ?? 0) || 0;
  } catch {
    return 0;
  }
};
const writeLocal = (userId: number, tour: TourId, v: number | null) => {
  try {
    if (v === null) localStorage.removeItem(LOCAL_KEY(userId, tour));
    else localStorage.setItem(LOCAL_KEY(userId, tour), String(v));
  } catch {}
};

interface Active {
  tour: TourId;
  steps: TourStep[];
  index: number;
  server?: ServerTourContext;
}

const trimSlash = (p: string) => (p.length > 1 && p.endsWith("/") ? p.slice(0, -1) : p);

/** De open server als het pad precies zijn console is (/servers/<uuid>), met wat de rondleiding erover moet weten. */
function useServerTour(pathname: string): { uuid: string | null; onConsole: boolean; ctx: ServerTourContext | undefined } {
  const uuid = isAdminPath(pathname) ? null : serverUuidFromPath(pathname);
  const q = trpc.servers.get.useQuery({ uuid: uuid ?? "" }, { enabled: !!uuid, retry: false, staleTime: 10_000 });
  const server = uuid && q.data?.uuid === uuid ? q.data : undefined;
  const tabs = useServerTabs(server);
  const ctx = server ? { type: server.type, hasAddress: !!(server.alias || server.primaryAddress), permissions: server.permissions, tabs: tabs.map((x) => x.key) } : undefined;
  return { uuid, onConsole: !!uuid && trimSlash(pathname) === `/servers/${encodeURIComponent(uuid)}`, ctx };
}

export function OnboardingTour({ me }: { me: Me }) {
  const pathname = usePathname() ?? "/";
  const router = useRouter();
  const utils = trpc.useUtils();
  const fullAdmin = me.isAdmin && me.totpEnabled && me.totpVerified;
  const tours = trpc.account.tours.useQuery(undefined, { staleTime: 5 * 60_000, retry: false });
  const save = trpc.account.saveTour.useMutation();
  const reset = trpc.account.resetTour.useMutation();
  const [active, setActive] = useState<Active | null>(null);
  /** Deze sessie al automatisch getoond of weggeklikt: niet nog eens automatisch. */
  const dismissed = useRef(new Set<TourId>());
  /** Gevraagd deel dat start zodra we in de juiste werkruimte zijn (na navigeren). */
  const [queued, setQueued] = useState<{ tour: TourId; all: boolean } | null>(null);
  const srv = useServerTour(pathname);
  const srvCtx = srv.ctx;
  const srvKey = srvCtx ? `${srvCtx.type}:${srvCtx.hasAddress}:${srvCtx.permissions.join(",")}:${srvCtx.tabs.join(",")}` : "";

  const begin = useCallback(
    (tour: TourId, all: boolean) => {
      const server = tour === "server" ? srvCtx : undefined;
      const steps = pendingSteps(tour, all ? [] : tours.data, fullAdmin, all, server);
      if (steps.length) setActive({ tour, steps, index: 0, server });
    },
    // srvKey: de context opnieuw alleen als er echt iets aan de server veranderd is
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [tours.data, fullAdmin, srvKey],
  );

  // Automatisch: Beheer-deel in Beheer, Panel-deel in Panel; alleen als er niets anders open staat.
  useEffect(() => {
    if (active || queued || !tours.data || isTourBlockedPath(pathname)) return;
    // Binnen één server in Beheer: het deel Server in Beheer (de menu-items van het gewone Beheer-deel staan daar niet).
    const adminSrv = adminServerUuidFromPath(pathname);
    if (adminSrv && !fullAdmin) return;
    const inAdmin = fullAdmin && isAdminPath(pathname);
    // Op een server: het deel Server (alleen op de console, zodra de server geladen is); de rest wacht tot daarna.
    if (!inAdmin && srv.uuid && (!srv.onConsole || !srvCtx)) return;
    const tour: TourId = adminSrv ? "admin-server" : inAdmin ? "admin" : srv.uuid ? "server" : "user";
    if (dismissed.current.has(tour)) return;
    const local = readLocal(me.user.id, tour);
    const server = tour === "server" ? srvCtx : undefined;
    const steps = pendingSteps(tour, tours.data, fullAdmin, false, server).filter((s) => s.since > local);
    if (!steps.length) return;
    let cancelled = false;
    const tryStart = () => {
      if (cancelled) return;
      if (modalOpen()) return void (timer = setTimeout(tryStart, 1000));
      dismissed.current.add(tour);
      setActive({ tour, steps, index: 0, server });
    };
    let timer = setTimeout(tryStart, 700);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // srvKey staat voor srvCtx (een nieuw object bij elke render)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, queued, tours.data, pathname, fullAdmin, me.user.id, srv.uuid, srv.onConsole, srvKey]);

  // Opnieuw starten (accountpagina, commandopalet): stand wissen en alle stappen tonen.
  useEffect(() => {
    const on = (e: Event) => {
      const tour = ((e as CustomEvent<{ tour?: TourId }>).detail?.tour ?? "user") as TourId;
      if ((tour === "admin" || tour === "admin-server") && !fullAdmin) return;
      writeLocal(me.user.id, tour, null);
      reset.mutate({ tour }, { onSuccess: () => void utils.account.tours.invalidate() });
      dismissed.current.add(tour);
      setActive(null);
      setQueued({ tour, all: true });
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, [fullAdmin, me.user.id, reset, utils]);

  // Een gevraagd deel start in de juiste werkruimte; zo nodig eerst daarheen.
  useEffect(() => {
    if (!queued) return;
    if (queued.tour === "server") {
      // Op de console van de open server, anders van de eerste eigen server; zonder server valt er niets te tonen.
      if (srv.uuid && !srv.onConsole) return void router.push(`/servers/${encodeURIComponent(srv.uuid)}`);
      if (!srv.uuid) {
        let gone = false;
        void utils.servers.list.fetch().then(
          (list) => {
            if (gone) return;
            const first = list[0];
            if (first) router.push(`/servers/${encodeURIComponent(first.uuid)}`);
            else setQueued(null);
          },
          () => !gone && setQueued(null),
        );
        return () => void (gone = true);
      }
      if (!srvCtx) return;
    } else if (queued.tour === "admin-server") {
      // Op een server in Beheer, anders de eerste server uit Beheer; zonder servers valt er niets te tonen.
      if (!adminServerUuidFromPath(pathname)) {
        let gone = false;
        void utils.admin.servers.list.fetch({ limit: 1 }).then(
          (page) => {
            if (gone) return;
            const first = page.items[0];
            if (first) router.push(`/admin/servers/${encodeURIComponent(first.uuid)}`);
            else setQueued(null);
          },
          () => !gone && setQueued(null),
        );
        return () => void (gone = true);
      }
    } else if (srv.uuid && queued.tour === "user") {
      router.push("/");
      return;
    }
    const want = queued.tour === "admin" || queued.tour === "admin-server";
    if (want !== isAdminPath(pathname) || (queued.tour === "admin" && adminServerUuidFromPath(pathname))) {
      router.push(want ? "/admin" : "/");
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const tryStart = () => {
      // bv. het palet sluit nog: zo meteen opnieuw
      if (modalOpen()) return void (timer = setTimeout(tryStart, 300));
      begin(queued.tour, queued.all);
      setQueued(null);
    };
    timer = setTimeout(tryStart, 400);
    return () => clearTimeout(timer);
    // srvKey staat voor srvCtx
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, pathname, router, begin, srv.uuid, srv.onConsole, srvKey, utils]);

  const finish = useCallback(
    (status: TourStatus, then?: () => void) => {
      if (!active) return;
      const version = tourVersion(active.tour);
      writeLocal(me.user.id, active.tour, version);
      // Meteen in de cache, zodat hij niet terugkomt voordat de server antwoordt.
      utils.account.tours.setData(undefined, (old) => [...(old ?? []).filter((p) => p.tour !== active.tour), { tour: active.tour, version, status, updatedAt: new Date() }]);
      save.mutate({ tour: active.tour, version, status }, { onSettled: () => void utils.account.tours.invalidate() });
      setActive(null);
      then?.();
    },
    [active, me.user.id, save, utils],
  );

  if (!active) return null;
  const step = active.steps[active.index]!;
  const last = active.index === active.steps.length - 1;
  return (
    <TourCard
      key={`${active.tour}-${step.id}`}
      step={step}
      server={active.server}
      index={active.index}
      total={active.steps.length}
      tour={active.tour}
      onBack={active.index > 0 ? () => setActive({ ...active, index: active.index - 1 }) : undefined}
      onNext={() => (last ? finish("completed") : setActive({ ...active, index: active.index + 1 }))}
      onSkip={() => finish("skipped")}
      onToAdmin={step.id === "admin-next" ? () => finish("completed", () => (dismissed.current.delete("admin"), router.push("/admin"))) : undefined}
    />
  );
}

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
}

function useTargetRect(step: TourStep): Rect | null {
  const [rect, setRect] = useState<Rect | null>(null);
  useLayoutEffect(() => {
    let el = findTarget(step.targets);
    el?.scrollIntoView?.({ block: "center", inline: "center" });
    let raf = 0;
    const measure = () => {
      if (!el || !el.isConnected) el = findTarget(step.targets);
      const r = el?.getBoundingClientRect();
      setRect((prev) => {
        if (!r || r.width === 0) return prev === null ? prev : null;
        const next = { top: r.top, left: r.left, width: r.width, height: r.height };
        return prev && prev.top === next.top && prev.left === next.left && prev.width === next.width && prev.height === next.height ? prev : next;
      });
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [step]);
  return rect;
}

const PAD = 6;
const GAP = 12;
const CARD_W = 352;

/** Plek van de kaart: rechts van het doel (zijbalk), anders eronder of erboven; altijd binnen het scherm. */
function placeCard(r: Rect, vw: number, vh: number, cardH: number): { top: number; left: number } {
  const w = Math.min(CARD_W, vw - 32);
  const clampX = (x: number) => Math.max(16, Math.min(x, vw - w - 16));
  const clampY = (y: number) => Math.max(16, Math.min(y, vh - cardH - 16));
  if (r.left + r.width + GAP + w + 16 <= vw && r.width < vw / 2) return { left: r.left + r.width + GAP + PAD, top: clampY(r.top - 8) };
  if (r.top + r.height + GAP + cardH + 16 <= vh) return { left: clampX(r.left), top: r.top + r.height + GAP + PAD };
  return { left: clampX(r.left), top: clampY(r.top - GAP - PAD - cardH) };
}

function TourCard({ step, server, index, total, tour, onBack, onNext, onSkip, onToAdmin }: { step: TourStep; server?: ServerTourContext; index: number; total: number; tour: TourId; onBack?: () => void; onNext: () => void; onSkip: () => void; onToAdmin?: () => void }) {
  const t = useT().onb.tour;
  const text = step.text(t, server);
  const id = useId();
  const card = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const rect = useTargetRect(step);
  const [size, setSize] = useState({ vw: 1024, vh: 768, h: 220 });
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  // Focus in de kaart; bij sluiten terug naar waar hij was.
  useEffect(() => {
    if (!mounted) return;
    const prev = document.activeElement as HTMLElement | null;
    primary.current?.focus({ preventScroll: true });
    return () => {
      if (prev && prev.isConnected && !card.current?.contains(prev)) prev.focus?.({ preventScroll: true });
    };
  }, [mounted]);
  useLayoutEffect(() => {
    const m = () => setSize({ vw: window.innerWidth, vh: window.innerHeight, h: card.current?.offsetHeight ?? 220 });
    m();
    window.addEventListener("resize", m);
    return () => window.removeEventListener("resize", m);
  }, [step]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onSkip();
    } else if (e.key === "ArrowRight" && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault();
      onNext();
    } else if (e.key === "ArrowLeft" && onBack) {
      e.preventDefault();
      onBack();
    } else if (e.key === "Tab") {
      // Focus blijft in de kaart.
      const f = Array.from(card.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? []);
      if (!f.length) return;
      const first = f[0]!;
      const lastEl = f[f.length - 1]!;
      if (e.shiftKey && document.activeElement === first) (e.preventDefault(), lastEl.focus());
      else if (!e.shiftKey && document.activeElement === lastEl) (e.preventDefault(), first.focus());
    }
  };

  if (!mounted) return null;
  const mobile = size.vw < 640;
  const pos = rect && !mobile ? placeCard(rect, size.vw, size.vh, size.h) : null;
  const last = index === total - 1;

  return createPortal(
    <div className="fixed inset-0 z-[80]" data-testid="tour" data-tour-id={tour} data-step={step.id}>
      {/* Klikvanger: de pagina eronder is even niet te bedienen. */}
      <div className={cn("absolute inset-0", !rect && "bg-black/55 backdrop-blur-[1px]")} aria-hidden onClick={(e) => e.stopPropagation()} />
      {rect && (
        <div
          aria-hidden
          data-testid="tour-spotlight"
          className="pointer-events-none absolute rounded-xl ring-2 ring-primary transition-all duration-200 motion-reduce:transition-none"
          style={{ top: rect.top - PAD, left: rect.left - PAD, width: rect.width + PAD * 2, height: rect.height + PAD * 2, boxShadow: "0 0 0 9999px rgb(0 0 0 / 0.55)" }}
        />
      )}
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        data-tour-card=""
        onKeyDown={onKeyDown}
        className={cn(
          "absolute rounded-2xl border border-border bg-popover p-5 text-popover-foreground shadow-pop outline-none",
          mobile ? "inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))]" : !pos && "left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2",
        )}
        style={mobile ? undefined : { width: Math.min(CARD_W, size.vw - 32), ...(pos ?? {}) }}
        data-testid="tour-card"
      >
        <div className="mb-1 text-xs font-medium text-muted-foreground" data-testid="tour-progress">
          {t.step(index + 1, total)}
        </div>
        <h2 id={`${id}-title`} className="text-base font-semibold">
          {text.title}
        </h2>
        <p id={`${id}-body`} className="mt-1.5 text-sm text-muted-foreground">
          {text.body}
        </p>
        <div className="mt-3 flex gap-1" aria-hidden>
          {Array.from({ length: total }, (_, i) => (
            <span key={i} className={cn("h-1 flex-1 rounded-full", i <= index ? "bg-primary" : "bg-muted")} />
          ))}
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={onSkip} data-testid="tour-skip">
            {t.skip}
          </Button>
          <div className="flex gap-2">
            {onBack && (
              <Button variant="outline" size="sm" onClick={onBack} data-testid="tour-back">
                {t.back}
              </Button>
            )}
            {onToAdmin ? (
              <Button ref={primary} size="sm" onClick={onToAdmin} data-testid="tour-next">
                {t.toAdmin}
              </Button>
            ) : (
              <Button ref={primary} size="sm" onClick={onNext} data-testid="tour-next">
                {last ? t.done : t.next}
              </Button>
            )}
          </div>
        </div>
        <p className="sr-only">{t.keys}</p>
      </div>
    </div>,
    document.body,
  );
}
