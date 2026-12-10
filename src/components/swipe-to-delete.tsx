"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/format";

/**
 * Carte « swipe to delete » façon grandes plateformes (iOS / 1xBet) :
 * - glissement vers la gauche, suivi direct puis résistance rubber-band ;
 * - relâchement passé le seuil : la carte reste OUVERTE et révèle « Supprimer »
 *   (aucune suppression accidentelle au doigt) ;
 * - appui sur « Supprimer » : la carte sort et se replie, puis onDelete() ;
 * - appui sur la carte ouverte : elle se referme sans naviguer ;
 * - balayage rapide et profond : suppression directe (raccourci standard).
 */
const OPEN_X = -104; // position « ouverte » : révèle le bouton
const MAX_DRAG = 168; // course maximale (rubber-band)
const DEEP_FLICK_X = -150; // balayage rapide → suppression directe
const FLICK_VELOCITY = 0.55; // px / ms
const EXIT_X = -460;
const EXIT_MS = 220;

export function SwipeToDelete({
  children,
  onDelete,
  disabled,
  deleteLabel = "Supprimer",
}: {
  children: ReactNode;
  onDelete: () => void;
  disabled?: boolean;
  deleteLabel?: string;
}) {
  const [tx, setTx] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [removing, setRemoving] = useState(false);
  const startX = useRef<number | null>(null);
  const startTx = useRef(0);
  const lastX = useRef(0);
  const lastT = useRef(0);
  const velocity = useRef(0);
  const moved = useRef(false);
  const deleteTimer = useRef<number | null>(null);
  const onDeleteRef = useRef(onDelete);
  onDeleteRef.current = onDelete;

  const open = !dragging && !removing && tx <= OPEN_X;

  // Démontage pendant la sortie : on ne perd jamais la suppression demandée.
  useEffect(
    () => () => {
      if (deleteTimer.current !== null) {
        window.clearTimeout(deleteTimer.current);
        deleteTimer.current = null;
        onDeleteRef.current();
      }
    },
    []
  );

  const resist = (raw: number) => {
    if (raw >= OPEN_X) return Math.min(0, raw);
    const over = OPEN_X - raw;
    return Math.max(-MAX_DRAG, OPEN_X - over * 0.4);
  };

  const triggerDelete = () => {
    if (removing || disabled) return;
    setRemoving(true);
    setTx(EXIT_X);
    deleteTimer.current = window.setTimeout(() => {
      deleteTimer.current = null;
      onDeleteRef.current();
    }, EXIT_MS);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled || removing) return;
    moved.current = false; // réarmé à chaque appui : plus de clic « mangé »
    startX.current = e.clientX;
    startTx.current = tx;
    lastX.current = e.clientX;
    lastT.current = e.timeStamp;
    velocity.current = 0;
    setDragging(true);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragging || startX.current === null) return;
    const dt = e.timeStamp - lastT.current;
    if (dt > 0) {
      const inst = (e.clientX - lastX.current) / dt;
      velocity.current = velocity.current * 0.6 + inst * 0.4;
      lastX.current = e.clientX;
      lastT.current = e.timeStamp;
    }
    const delta = e.clientX - startX.current;
    if (Math.abs(delta) > 6) moved.current = true;
    setTx(resist(startTx.current + delta));
  };

  const finish = () => {
    if (!dragging) return;
    setDragging(false);
    startX.current = null;
    const fastFlick = velocity.current <= -FLICK_VELOCITY && tx <= DEEP_FLICK_X;
    if (fastFlick) {
      triggerDelete();
      return;
    }
    // Passé le seuil : la carte reste ouverte (validation par le tap sur « Supprimer »).
    setTx(tx <= OPEN_X ? OPEN_X : 0);
  };

  const onClickCapture = (e: React.MouseEvent) => {
    if (moved.current) {
      // après un glissement, on ne déclenche jamais le lien de la carte.
      moved.current = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (open) {
      // carte ouverte : le tap referme au lieu de naviguer.
      e.preventDefault();
      e.stopPropagation();
      setTx(0);
    }
  };

  return (
    <div
      className={cn(
        "grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-300 ease-out",
        removing && "grid-rows-[0fr] opacity-0"
      )}
    >
      <div className="min-h-0 overflow-hidden">
        <div
          className={cn(
            "relative overflow-hidden rounded-2xl",
            removing && "pointer-events-none"
          )}
        >
          {/* Fond rouge « Supprimer » : cliquable uniquement quand la carte est ouverte */}
          <button
            type="button"
            tabIndex={-1}
            aria-hidden={!open}
            disabled={!open}
            onClick={triggerDelete}
            className={cn(
              "absolute inset-y-0 right-0 flex items-center justify-end gap-1.5 bg-betclic-red pr-4 text-white",
              disabled && "opacity-40",
              !open && "pointer-events-none"
            )}
          >
            <Trash2
              className="h-4 w-4"
              style={{ transform: open ? "scale(1.1)" : "scale(0.9)" }}
              strokeWidth={2.3}
            />
            <span className="font-display text-[11.5px] font-medium">{deleteLabel}</span>
          </button>

          <div
            onClickCapture={onClickCapture}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finish}
            onPointerCancel={finish}
            style={{
              transform: `translateX(${tx}px)`,
              transition: dragging
                ? "none"
                : "transform 320ms cubic-bezier(0.22, 1, 0.36, 1)",
              touchAction: "pan-y",
            }}
            className="relative select-none will-change-transform"
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
