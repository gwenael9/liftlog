import { useState, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import {
  useSession,
  useDeleteSession,
  useBulkUpdateSets,
  useDeleteSet,
  useUpdateSession,
} from "@/shared/hooks/useSessions";
import type { SetResponseDto, BulkUpdateSetsDto } from "@/shared/api/sessions";
import type {
  SetEditValue,
  AddRow,
  ExerciseGroup,
  SegmentEditValue,
} from "@/views/sessions/types/session";
import { emptyAddRow } from "@/views/sessions/types/session";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useExercises } from "@/shared/hooks/useExercices";

// `session` est optionnel pour la mÃªme raison que useTemplateEditor : le hook
// est appelÃ© avant les guards loading/notFound dans SessionDetailPage.
export function useSessionEditor(id: string) {
  const { t } = useTranslation();
  const navigate = useNavigate();

  const { data: session, isLoading } = useSession(id);
  const { data: exercises } = useExercises();
  const bulkUpdateSets = useBulkUpdateSets(id);
  const updateSession = useUpdateSession(id);
  const deleteSession = useDeleteSession();
  const deleteSet = useDeleteSet(id);

  // notesOverride = undefined signifie "pas encore modifiÃ©" â€” distinct de ""
  // ce qui permet de dÃ©tecter si l'utilisateur a rÃ©ellement changÃ© les notes.
  const [notesOverride, setNotesOverride] = useState<string | undefined>(
    undefined,
  );
  const notes = notesOverride ?? session?.notes ?? "";
  const notesDirty =
    notesOverride !== undefined && notesOverride !== (session?.notes ?? "");

  // Overlay des Ã©ditions utilisateur, keyed par set ID. Les valeurs serveur
  // restent la rÃ©fÃ©rence â€” patches ne contient que les champs modifiÃ©s.
  const [patches, setPatches] = useState<Record<string, Partial<SetEditValue>>>(
    {},
  );

  // Nouvelles sÃ©ries en attente d'envoi, groupÃ©es par exercice.
  const [pendingRows, setPendingRows] = useState<Record<string, AddRow[]>>({});

  const [activeIndex, setActiveIndex] = useState(0);

  // IDs retirÃ©s de l'UI immÃ©diatement, suppression rÃ©elle diffÃ©rÃ©e Ã  saveAll.
  const [deletingSetIds, setDeletingSetIds] = useState<Set<string>>(new Set());
  const [pendingDeleteIds, setPendingDeleteIds] = useState<Set<string>>(
    new Set(),
  );

  // Ordre local des exercices, keyed par exerciseId. Permet de rÃ©ordonner
  // sans toucher au serveur avant la sauvegarde.
  const [orderOverride, setOrderOverride] = useState<Record<string, number>>(
    {},
  );

  // Exercices ajoutÃ©s localement, pas encore persistÃ©s â€” affichÃ©s dans le
  // carousel avec leurs pendingRows, envoyÃ©s au serveur Ã  la sauvegarde.
  const [pendingExerciseIds, setPendingExerciseIds] = useState<string[]>([]);

  // Sous-ensemble de pendingExerciseIds crÃ©Ã©s via "remplacer l'exercice" â€” leurs
  // pendingRows sont envoyÃ©es telles quelles Ã  la sauvegarde mÃªme si elles sont
  // vides (cas d'une sÃ©ance issue d'un template, oÃ¹ les sÃ©ries n'ont pas encore
  // de reps/poids/durÃ©e renseignÃ©s).
  const [carriedOverExerciseIds, setCarriedOverExerciseIds] = useState<
    Set<string>
  >(new Set());

  const [addOpen, setAddOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Exercice ciblÃ© par le bouton "remplacer" â€” ouvre AddExerciseDialog en mode switch.
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchTargetId, setSwitchTargetId] = useState<string | null>(null);

  // Regroupe les sets par exercice en respectant l'ordre et en excluant les
  // sets en cours de suppression optimiste.
  const setsByExercise = useMemo((): ExerciseGroup[] => {
    if (!session) return [];
    const map = new Map<string, SetResponseDto[]>();
    for (const s of [...(session.session_sets ?? [])].sort((a, b) =>
      a.exercise_order !== b.exercise_order
        ? a.exercise_order - b.exercise_order
        : a.set_index - b.set_index,
    )) {
      if (deletingSetIds.has(s.id)) continue;
      const list = map.get(s.exercise_id) ?? [];
      list.push(s);
      map.set(s.exercise_id, list);
    }
    const serverGroups = Array.from(map.entries())
      .filter(([, sets]) => sets.length > 0)
      .map(([exId, sets]) => ({
        exerciseId: exId,
        exerciseSlug: sets[0].exercise.slug,
        trackingType: (sets[0].exercise.tracking_type ?? "strength") as
          | "strength"
          | "duration",
        exerciseOrder: orderOverride[exId] ?? sets[0].exercise_order,
        sets,
        // Le PR vient de la liste des exercices : l'exercice embarqué dans
        // chaque série ne le porte pas.
        exercisePr: exercises?.find((e) => e.id === exId)?.pr ?? null,
      }))
      .sort((a, b) => a.exerciseOrder - b.exerciseOrder);

    // Ajoute les exercices locaux (pas encore sur le serveur)
    const pendingGroups: ExerciseGroup[] = [];
    for (const exId of pendingExerciseIds) {
      if (map.has(exId)) continue; // dÃ©jÃ  en session serveur
      const exInfo = (exercises ?? []).find((e) => e.id === exId);
      if (!exInfo) continue;
      pendingGroups.push({
        exerciseId: exId,
        exerciseSlug: exInfo.slug,
        trackingType: (exInfo.tracking_type ?? "strength") as
          | "strength"
          | "duration",
        exerciseOrder:
          orderOverride[exId] ?? serverGroups.length + pendingGroups.length,
        sets: [],
        exercisePr: exInfo.pr ?? null,
      });
    }

    return [...serverGroups, ...pendingGroups].sort(
      (a, b) => a.exerciseOrder - b.exerciseOrder,
    );
  }, [session, deletingSetIds, orderOverride, pendingExerciseIds, exercises]);

  const total = setsByExercise.length;
  // clampedIndex Ã©vite un index hors-limites si un exercice est supprimÃ©
  // pendant que son groupe est actif.
  const clampedIndex = Math.min(activeIndex, Math.max(0, total - 1));
  const group = setsByExercise[clampedIndex];

  // Fusionne patch local par-dessus la valeur serveur pour un set donnÃ©.
  // Le premier segment (s'il existe) est portÃ© par reps/weight_kg au niveau
  // racine ; les segments suivants sont les paliers additionnels du drop set.
  function serverExtraSegmentsOf(set: SetResponseDto): SegmentEditValue[] {
    return (set.segments ?? []).slice(1).map((seg) => ({
      reps: String(seg.reps),
      weight_kg: seg.weight_kg != null ? String(seg.weight_kg) : "",
    }));
  }

  function resolveEditValue(set: SetResponseDto): SetEditValue {
    const patch = patches[set.id] ?? {};
    const serverExtraSegments = serverExtraSegmentsOf(set);
    return {
      reps: patch.reps ?? (set.reps != null ? String(set.reps) : ""),
      weight_kg:
        patch.weight_kg ?? (set.weight_kg != null ? String(set.weight_kg) : ""),
      duration_min:
        patch.duration_min ??
        (set.duration_min != null ? String(set.duration_min) : ""),
      extraSegments: patch.extraSegments ?? serverExtraSegments,
    };
  }

  // CalculÃ© uniquement pour le groupe visible â€” Ã©vite de rÃ©soudre tous les patches
  // Ã  chaque render.
  const groupEditValues: Record<string, SetEditValue> = group
    ? Object.fromEntries(
        group.sets.map((set) => [set.id, resolveEditValue(set)]),
      )
    : {};

  function isGroupDirty(g: ExerciseGroup): boolean {
    if ((pendingRows[g.exerciseId] ?? []).length > 0) return true;
    return g.sets.some((set) => {
      const patch = patches[set.id];
      if (!patch) return false;
      return (
        (patch.reps !== undefined &&
          patch.reps !== (set.reps != null ? String(set.reps) : "")) ||
        (patch.weight_kg !== undefined &&
          patch.weight_kg !==
            (set.weight_kg != null ? String(set.weight_kg) : "")) ||
        (patch.duration_min !== undefined &&
          patch.duration_min !==
            (set.duration_min != null ? String(set.duration_min) : "")) ||
        (patch.extraSegments !== undefined &&
          JSON.stringify(patch.extraSegments) !==
            JSON.stringify(serverExtraSegmentsOf(set)))
      );
    });
  }

  // Construit le tableau `segments` Ã  envoyer Ã  l'API Ã  partir des reps/poids
  // du premier palier + des paliers additionnels ; null si pas de drop set.
  function buildSegments(
    reps: string,
    weight_kg: string,
    extraSegments: SegmentEditValue[],
  ): { reps: number; weight_kg: number | null }[] | null {
    if (extraSegments.length === 0) return null;
    const toSegment = (r: string, w: string) => ({
      reps: r ? Number(r) : 0,
      weight_kg: w ? Number(w) : null,
    });
    return [
      toSegment(reps, weight_kg),
      ...extraSegments.map((s) => toSegment(s.reps, s.weight_kg)),
    ];
  }

  const orderDirty = Object.keys(orderOverride).length > 0;
  const isAnyDirty =
    notesDirty ||
    orderDirty ||
    pendingDeleteIds.size > 0 ||
    pendingExerciseIds.length > 0 ||
    setsByExercise.some(isGroupDirty);

  function moveExercise(dir: "up" | "down") {
    const targetIndex = dir === "up" ? clampedIndex - 1 : clampedIndex + 1;
    if (targetIndex < 0 || targetIndex >= total) return;

    const current = setsByExercise[clampedIndex];
    const target = setsByExercise[targetIndex];
    const currentOrder = current.exerciseOrder;
    const targetOrder = target.exerciseOrder;

    setOrderOverride((prev) => ({
      ...prev,
      [current.exerciseId]: targetOrder,
      [target.exerciseId]: currentOrder,
    }));
    setActiveIndex(targetIndex);
  }

  function patchEdit(setId: string, patch: Partial<SetEditValue>) {
    setPatches((prev) => ({ ...prev, [setId]: { ...prev[setId], ...patch } }));
  }

  function addPendingRow(exerciseId: string) {
    setPendingRows((prev) => ({
      ...prev,
      [exerciseId]: [...(prev[exerciseId] ?? []), emptyAddRow()],
    }));
  }

  function patchPendingRow(
    exerciseId: string,
    i: number,
    patch: Partial<AddRow>,
  ) {
    setPendingRows((prev) => ({
      ...prev,
      [exerciseId]: prev[exerciseId].map((r, idx) =>
        idx === i ? { ...r, ...patch } : r,
      ),
    }));
  }

  function removePendingRow(exerciseId: string, i: number) {
    setPendingRows((prev) => ({
      ...prev,
      [exerciseId]: prev[exerciseId].filter((_, idx) => idx !== i),
    }));
  }

  // Retire le set de l'UI immÃ©diatement â€” suppression rÃ©elle diffÃ©rÃ©e Ã  saveAll.
  function handleDeleteSet(setId: string) {
    setDeletingSetIds((prev) => new Set([...prev, setId]));
    setPendingDeleteIds((prev) => new Set([...prev, setId]));
    setPatches((prev) => {
      const n = { ...prev };
      delete n[setId];
      return n;
    });
  }

  // Envoie patches + pendingRows en bulk, notes en parallÃ¨le si modifiÃ©es.
  async function saveAll() {
    const body: BulkUpdateSetsDto = { updates: [], creates: [] };

    for (const g of setsByExercise) {
      for (const set of g.sets) {
        const vals = resolveEditValue(set);
        const segments = buildSegments(
          vals.reps,
          vals.weight_kg,
          vals.extraSegments,
        );
        body.updates.push({
          id: set.id,
          exercise_order:
            orderOverride[g.exerciseId] !== undefined
              ? g.exerciseOrder
              : undefined,
          reps: vals.reps ? Number(vals.reps) : undefined,
          weight_kg: vals.weight_kg ? Number(vals.weight_kg) : undefined,
          duration_min: vals.duration_min
            ? Number(vals.duration_min)
            : undefined,
          segments,
        });
      }
      const pending = carriedOverExerciseIds.has(g.exerciseId)
        ? (pendingRows[g.exerciseId] ?? [])
        : (pendingRows[g.exerciseId] ?? []).filter(
            (r) => r.reps || r.weight_kg || r.duration_min,
          );
      for (let i = 0; i < pending.length; i++) {
        const row = pending[i];
        const segments = buildSegments(
          row.reps,
          row.weight_kg,
          row.extraSegments,
        );
        body.creates?.push({
          exercise_id: g.exerciseId,
          exercise_order: g.exerciseOrder,
          set_index: g.sets.length + i + 1,
          reps: row.reps ? Number(row.reps) : undefined,
          weight_kg: row.weight_kg ? Number(row.weight_kg) : undefined,
          duration_min: row.duration_min ? Number(row.duration_min) : undefined,
          segments: segments ?? undefined,
          performed_at: new Date().toISOString(),
        });
      }
    }

    // Les deletes tournent d'abord : bulkUpdateSets passe en dernier pour que
    // son invalidate/refetch reflÃ¨te bien l'Ã©tat final (sinon un refetch de
    // delete peut Ã©craser le cache avant que les crÃ©ations soient committÃ©es).
    await Promise.all(
      [...pendingDeleteIds].map((id) => deleteSet.mutateAsync(id)),
    );

    const promises: Promise<unknown>[] = [bulkUpdateSets.mutateAsync(body)];
    if (notesDirty) promises.push(updateSession.mutateAsync({ notes }));
    await Promise.all(promises);

    setPatches({});
    setPendingRows({});
    setOrderOverride({});
    setPendingExerciseIds([]);
    setCarriedOverExerciseIds(new Set());
    setDeletingSetIds(new Set());
    setPendingDeleteIds(new Set());
    setNotesOverride(undefined);
    toast.success(t("sessions.saved"));
  }

  function cancelAll() {
    setPatches({});
    setPendingRows({});
    setOrderOverride({});
    setPendingExerciseIds([]);
    setCarriedOverExerciseIds(new Set());
    setDeletingSetIds(new Set());
    setPendingDeleteIds(new Set());
    setNotesOverride(undefined);
  }

  // Ajoute un exercice localement â€” aucun appel API, tout est envoyÃ© Ã  saveAll.
  function handleAddExercise(exerciseId: string, rows: AddRow[]) {
    const existingGroup = setsByExercise.find(
      (g) => g.exerciseId === exerciseId,
    );

    if (!existingGroup) {
      setPendingExerciseIds((prev) =>
        prev.includes(exerciseId) ? prev : [...prev, exerciseId],
      );
    }

    const filledRows = rows.filter(
      (r) => r.reps || r.weight_kg || r.duration_min,
    );
    if (filledRows.length > 0) {
      setPendingRows((prev) => ({
        ...prev,
        [exerciseId]: [...(prev[exerciseId] ?? []), ...filledRows],
      }));
    }

    // Navigue vers le groupe ; s'il est nouveau, il apparaÃ®tra en dernier aprÃ¨s re-render.
    const existingIndex = setsByExercise.findIndex(
      (g) => g.exerciseId === exerciseId,
    );
    setActiveIndex(
      existingIndex !== -1 ? existingIndex : setsByExercise.length,
    );
  }

  function openSwitchDialog(exerciseId: string) {
    setSwitchTargetId(exerciseId);
    setSwitchOpen(true);
  }

  // Remplace un exercice par un autre en conservant ses sÃ©ries (valeurs reportÃ©es
  // telles quelles). Si l'exercice n'est pas encore persistÃ©, renomme juste la clÃ© ;
  // sinon ses sets serveur sont marquÃ©s supprimÃ©s et de nouvelles pending rows
  // portent les mÃªmes valeurs sous le nouvel exercice.
  function handleSwitchExercise(oldExerciseId: string, newExerciseId: string) {
    if (oldExerciseId === newExerciseId) return;
    const oldGroup = setsByExercise.find((g) => g.exerciseId === oldExerciseId);
    if (!oldGroup) return;

    // Le nouvel exercice hÃ©rite de l'exerciseOrder de l'ancien pour rester
    // Ã  la mÃªme position dans le carousel au lieu d'atterrir en fin de liste.
    setOrderOverride((prev) => {
      const n = { ...prev };
      delete n[oldExerciseId];
      n[newExerciseId] = oldGroup.exerciseOrder;
      return n;
    });

    if (pendingExerciseIds.includes(oldExerciseId)) {
      setPendingExerciseIds((prev) =>
        prev.map((id) => (id === oldExerciseId ? newExerciseId : id)),
      );
      setPendingRows((prev) => {
        const { [oldExerciseId]: rows, ...rest } = prev;
        return rows ? { ...rest, [newExerciseId]: rows } : prev;
      });
      setCarriedOverExerciseIds((prev) => {
        if (!prev.has(oldExerciseId)) return prev;
        const n = new Set(prev);
        n.delete(oldExerciseId);
        n.add(newExerciseId);
        return n;
      });
    } else {
      const carriedRows: AddRow[] = oldGroup.sets.map((set) =>
        resolveEditValue(set),
      );
      const oldSetIds = oldGroup.sets.map((s) => s.id);
      setDeletingSetIds((prev) => new Set([...prev, ...oldSetIds]));
      setPendingDeleteIds((prev) => new Set([...prev, ...oldSetIds]));
      setCarriedOverExerciseIds((prev) => new Set([...prev, newExerciseId]));
      setPatches((prev) => {
        const n = { ...prev };
        for (const id of oldSetIds) delete n[id];
        return n;
      });
      setPendingExerciseIds((prev) => [...prev, newExerciseId]);
      if (carriedRows.length > 0) {
        setPendingRows((prev) => ({
          ...prev,
          [newExerciseId]: [...(prev[newExerciseId] ?? []), ...carriedRows],
        }));
      }
    }
  }

  function submitSwitch(newExerciseId: string) {
    if (switchTargetId) handleSwitchExercise(switchTargetId, newExerciseId);
    setSwitchOpen(false);
    setSwitchTargetId(null);
  }

  function handleDeleteSession() {
    deleteSession.mutate(id, { onSuccess: () => navigate("/sessions") });
  }

  return {
    session,
    exercises,
    isLoading,
    notes,
    notesDirty,
    setNotesOverride,
    setsByExercise,
    total,
    clampedIndex,
    group,
    groupEditValues,
    pendingRows,
    isAnyDirty,
    addOpen,
    setAddOpen,
    deleteOpen,
    setDeleteOpen,
    switchOpen,
    setSwitchOpen,
    openSwitchDialog,
    submitSwitch,
    activeIndex,
    setActiveIndex,
    moveExercise,
    patchEdit,
    addPendingRow,
    patchPendingRow,
    removePendingRow,
    handleDeleteSet,
    saveAll,
    cancelAll,
    handleAddExercise,
    handleDeleteSession,
    isSaving: bulkUpdateSets.isPending,
    isDeleting: deleteSession.isPending,
  };
}
