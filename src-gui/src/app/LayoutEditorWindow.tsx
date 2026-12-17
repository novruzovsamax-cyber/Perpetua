/*
 * Perpetua - open-source and cross-platform KVM software.
 * Copyright (c) 2026 Federico Izzi.
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import {useCallback, useEffect, useLayoutEffect, useRef, useState} from "react";
import {emit, listen, type UnlistenFn} from "@tauri-apps/api/event";
import {getCurrentWindow} from "@tauri-apps/api/window";
import {motion} from "motion/react";
import {ChevronDown, Eye, EyeOff, LoaderCircle} from "lucide-react";

import {LayoutEditor, type LayoutEditorClient} from "./components/LayoutEditor";
import {Tooltip} from "./components/ui/tooltip";
import {ALERT_COLOR, alertOfState} from "./components/ui/alert-dot";
import type {LayoutIssue, MonitorInfo, MonitorWorkspace, WorkspaceBox} from "./api/Interface";
import {asEdited, monitorAsRect, placementAsRect, rectsOverlap, type EditorPlacement} from "./commons/layout";
import {MonitorGeometryEditor, type GeometryTarget} from "./components/MonitorGeometryEditor";


// Payload exchanged with the main window. Main emits "init", editor replies "ready", then "save"/"cancel".
export interface LayoutEditorInitPayload {
    serverMonitors: MonitorInfo[];
    clients: LayoutEditorClient[];
    // Where each placement routes now, with the daemon's verdict (placementsForEditor).
    placements: EditorPlacement[];
    issues?: LayoutIssue[];
    preselectClientUid?: string;
    monitorWorkspace?: MonitorWorkspace;
}

export interface LayoutEditorSavePayload {
    // Ghosts included: only Forget removes them.
    placements: EditorPlacement[];
    monitorWorkspace?: MonitorWorkspace;
}

const LAYOUT_INIT_EVENT = "layout-editor:init";
const LAYOUT_READY_EVENT = "layout-editor:ready";
const LAYOUT_SAVE_EVENT = "layout-editor:save";
const LAYOUT_CANCEL_EVENT = "layout-editor:cancel";

// Up to this many issues the list starts open; more start folded into the counts.
const ISSUES_OPEN_UP_TO = 2;
// Vertical padding of the editor around its canvas (p-3).
const EDITOR_PADDING_Y = 24;

export default function LayoutEditorWindow() {
    const [initialised, setInitialised] = useState(false);
    const [serverMonitors, setServerMonitors] = useState<MonitorInfo[]>([]);
    const [monitorWorkspace, setMonitorWorkspace] = useState<MonitorWorkspace>({});
    const [clients, setClients] = useState<LayoutEditorClient[]>([]);
    const [placements, setPlacements] = useState<EditorPlacement[]>([]);
    const [issues, setIssues] = useState<LayoutIssue[]>([]);
    const [showInactive, setShowInactive] = useState(false);
    // null: follow the number of issues; set once the admin folds or unfolds the list.
    const [issuesOpen, setIssuesOpen] = useState<boolean | null>(null);
    const [preselectClientUid, setPreselectClientUid] = useState<
        string | undefined
    >(undefined);
    const [valid, setValid] = useState(true);
    // The canvas takes what the window leaves below the header and the issues.
    const editorAreaRef = useRef<HTMLDivElement | null>(null);
    const [editorAreaHeight, setEditorAreaHeight] = useState<number | null>(null);
    const initialPlacementsRef = useRef<EditorPlacement[]>([]);
    // Set by the first edit (drag, add, remove, Forget): a refresh may no longer replace the placements.
    const dirtyRef = useRef(false);
    // Mirror of `initialised` for the persistent listener: re-INIT must refresh sidebar without clobbering drags.
    const initialisedRef = useRef(false);
    const closingRef = useRef(false);

    
    const closeEditor = useCallback(async (emitCancel: boolean) => {
        if (closingRef.current) return;
        closingRef.current = true;
        if (emitCancel) {
            try {
                await emit(LAYOUT_CANCEL_EVENT, {});
            } catch (err) {
                console.error("Failed to emit layout editor cancel", err);
            }
        }
        try {
            await getCurrentWindow().hide();
        } catch (_) {
            // hot-reload in dev can race here; state cleanup still matters.
        }
        initialisedRef.current = false;
        dirtyRef.current = false;
        setShowInactive(false);
        setIssuesOpen(null);
        setInitialised(false);
    }, []);

    const editPlacements = useCallback((next: EditorPlacement[]) => {
        dirtyRef.current = true;
        setPlacements(next);
    }, []);

    useLayoutEffect(() => {
        const area = editorAreaRef.current;
        if (!area) return;
        const observer = new ResizeObserver((entries) => {
            for (const e of entries) setEditorAreaHeight(e.contentRect.height);
        });
        observer.observe(area);
        return () => observer.disconnect();
    }, []);

    useEffect(() => {
        let unlisten: UnlistenFn | null = null;
        (async () => {
            unlisten = await getCurrentWindow().onCloseRequested(async (event) => {
                event.preventDefault();
                await closeEditor(true);
            });
        })();
        return () => {
            if (unlisten) unlisten();
        };
    }, [closeEditor]);

    useEffect(() => {
        let unlisten: UnlistenFn | null = null;
        (async () => {
            unlisten = await listen<LayoutEditorInitPayload>(
                LAYOUT_INIT_EVENT,
                (event) => {
                    closingRef.current = false;
                    const data = event.payload;
                    setServerMonitors(data.serverMonitors || []);
                    setClients(data.clients || []);
                    setPreselectClientUid(data.preselectClientUid);
                    setIssues(data.issues || []);
                    // Later INITs are live refreshes: they replace the placements until the admin edits.
                    if (!initialisedRef.current || !dirtyRef.current) {
                        setPlacements(data.placements || []);
                        setMonitorWorkspace(data.monitorWorkspace ?? {});
                        initialPlacementsRef.current = data.placements || [];
                        initialisedRef.current = true;
                        setInitialised(true);
                    } else {
                        // A client monitor changed size: take the daemon's resized placement.
                        const fresh = new Map(
                            (data.placements || []).map((p) => [`${p.client_uid}:${p.client_monitor_id}`, p]),
                        );
                        setPlacements((prev) => prev.map((p) => {
                            const f = fresh.get(`${p.client_uid}:${p.client_monitor_id}`);
                            return f && !p.custom_size && (f.width !== p.width || f.height !== p.height)
                                ? {...p, width: f.width, height: f.height}
                                : p;
                        }));
                    }
                },
            );
            // Emit AFTER attaching the listener — otherwise INIT can fire before we're listening.
            await emit(LAYOUT_READY_EVENT, {});
        })();
        return () => {
            if (unlisten) unlisten();
        };
    }, []);

    const waitingForClientMonitors = !!preselectClientUid
        && !clients.find((client) => client.uid === preselectClientUid)?.monitors?.length;
    const [monitorWaitDelayed, setMonitorWaitDelayed] = useState(false);
    useEffect(() => {
        setMonitorWaitDelayed(false);
        if (!initialised || !waitingForClientMonitors) return;
        const timer = setTimeout(() => setMonitorWaitDelayed(true), 15000);
        return () => clearTimeout(timer);
    }, [initialised, waitingForClientMonitors, preselectClientUid]);
    const monitorKey = (m: MonitorInfo) => m.name || String(m.monitor_id);
    const effectiveMonitors = serverMonitors.map((m) => ({
        ...m, workspace: monitorKey(m) in monitorWorkspace ? monitorWorkspace[monitorKey(m)] ?? undefined : m.workspace,
    }));
    const workspaceMonitors = effectiveMonitors.map((m) => {
        if (!m.workspace) return m;
        const [min_x, min_y, max_x, max_y] = m.workspace;
        return {...m, min_x, min_y, max_x, max_y};
    });
    const serverOverlap = Object.keys(monitorWorkspace).length > 0 && workspaceMonitors.some((m, i) =>
        workspaceMonitors.slice(i + 1).some((n) => rectsOverlap(monitorAsRect(m), monitorAsRect(n))));
    const targets = effectiveMonitors.map((m, i): GeometryTarget => ({
        key: `server:${monitorKey(m)}`,
        label: `Server monitor ${m.monitor_id}`,
        monitor: m,
        rect: monitorAsRect(workspaceMonitors[i]),
    }));
    placements.forEach((p, index) => {
        if (p.state === "inactive") return;
        const client = clients.find((c) => c.uid === p.client_uid);
        const monitor = client?.monitors?.find((m) => m.monitor_id === p.client_monitor_id);
        if (monitor) targets.push({
            key: String(index),
            label: `${client?.name} monitor ${p.client_monitor_id}`,
            monitor,
            rect: placementAsRect(p),
        });
    });
    const canSave = initialised && valid && !serverOverlap && !waitingForClientMonitors;

    function editGeometry(target: GeometryTarget, box: WorkspaceBox | null) {
        if (target.key.startsWith("server:")) {
            dirtyRef.current = true;
            setMonitorWorkspace((prev) => ({...prev, [monitorKey(target.monitor)]: box}));
            return;
        }
        const index = Number(target.key);
        const placement = placements[index];
        const [x0, y0, x1, y1] = box ?? [
            target.rect.x,
            target.rect.y,
            target.rect.x + target.monitor.max_x - target.monitor.min_x,
            target.rect.y + target.monitor.max_y - target.monitor.min_y,
        ];
        let x = x0;
        let y = y0;
        const oldRight = target.rect.x + target.rect.width;
        const oldBottom = target.rect.y + target.rect.height;
        for (const m of workspaceMonitors) {
            if (x0 === target.rect.x && oldRight === m.min_x &&
                target.rect.y < m.max_y && oldBottom > m.min_y) x = m.min_x - (x1 - x0);
            if (y0 === target.rect.y && oldBottom === m.min_y &&
                target.rect.x < m.max_x && oldRight > m.min_x) y = m.min_y - (y1 - y0);
        }
        const next = placements.slice();
        next[index] = {
            ...asEdited(placement),
            workspace_x: x,
            workspace_y: y,
            width: x1 - x0,
            height: y1 - y0,
            custom_size: box !== null,
        };
        editPlacements(next);
    }
    // Ghosts are counted, not listed: they raise no alert.
    const alerting = issues.filter((i) => alertOfState(i.state) !== null);
    const inactiveCount = placements.filter((p) => p.state === "inactive").length;
    const errorCount = alerting.filter((i) => alertOfState(i.state) === "error").length;
    const adjustedCount = alerting.length - errorCount;
    const showIssues = issuesOpen ?? alerting.length <= ISSUES_OPEN_UP_TO;
    const inactiveLabel = showInactive ? "Hide inactive monitors" : "Show inactive monitors";

    async function handleSave() {
        if (!canSave) return;
        const payload: LayoutEditorSavePayload = {
            placements,
            ...(Object.keys(monitorWorkspace).length ? {monitorWorkspace} : {}),
        };
        await emit(LAYOUT_SAVE_EVENT, payload);
        await closeEditor(false);
    }

    async function handleCancel() {
        await closeEditor(true);
    }

    return (
        <div
            data-tauri-drag-region
            className="w-screen h-screen p-4 box-border flex flex-col gap-3"
            style={{
                backgroundColor: "var(--app-bg-secondary)",
                color: "var(--app-text-primary)",
            }}
        >
            <div data-tauri-drag-region className="flex items-center gap-3 select-none">
                <span
                    className="text-lg font-bold"
                    style={{ color: "var(--app-text-primary)" }}
                >
                    Layout Configuration
                </span>
                <div data-tauri-drag-region style={{ flex: 1, height: "100%" }} />
                <motion.button
                    type="button"
                    whileHover={{scale: 1.02}}
                    whileTap={{scale: 0.98}}
                    onClick={handleCancel}
                    className="px-4 py-2 rounded-lg border text-sm font-semibold transition-all duration-200 shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{
                        borderColor: "var(--app-input-border)",
                        backgroundColor: "var(--app-bg-tertiary)",
                        color: "var(--app-text-primary)",
                        cursor: "pointer",
                        outlineColor: "var(--app-primary-light)",
                    }}
                >
                    Cancel
                </motion.button>
                <motion.button
                    type="button"
                    whileHover={canSave ? {scale: 1.02} : undefined}
                    whileTap={canSave ? {scale: 0.98} : undefined}
                    onClick={handleSave}
                    disabled={!canSave}
                    className="px-4 py-2 rounded-lg border-none text-sm font-semibold transition-all duration-200 shadow-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                    style={{
                        backgroundColor: canSave
                            ? "var(--app-primary)"
                            : "var(--app-bg-tertiary)",
                        color: canSave ? "white" : "var(--app-text-muted)",
                        cursor: canSave ? "pointer" : "not-allowed",
                        outlineColor: "var(--app-primary-light)",
                    }}
                >
                    Save Layout
                </motion.button>
            </div>

            {initialised && waitingForClientMonitors && (
                <div role="status" className="flex items-start gap-2 text-sm px-3 py-2 rounded-lg"
                     style={{backgroundColor: "var(--app-bg-tertiary)", color: "var(--app-text-secondary)"}}>
                    <LoaderCircle size={16} className="animate-spin shrink-0 mt-0.5"/>
                    <span>{monitorWaitDelayed
                        ? "Still waiting for the client's monitors. Check that the client is connected. You can close this editor and reopen it from Manage Clients."
                        : "Waiting for the client's monitors… They will appear automatically when the connection is ready."}</span>
                </div>
            )}

            {initialised && (alerting.length > 0 || inactiveCount > 0) && (
                <section aria-label="Layout status" className="flex flex-col text-sm rounded-lg"
                         style={{backgroundColor: "var(--app-bg-tertiary)", color: "var(--app-text-secondary)"}}>
                    <div className="flex items-center gap-3 px-3 py-1.5">
                        {alerting.length > 0 ? (
                            <button
                                type="button"
                                aria-expanded={showIssues}
                                aria-controls="layout-issues"
                                onClick={() => setIssuesOpen(!showIssues)}
                                className="flex items-center gap-3 min-w-0 cursor-pointer rounded-md px-1 -mx-1 py-0.5 hover:brightness-110 focus-visible:outline focus-visible:outline-2"
                                style={{outlineColor: "var(--app-primary-light)"}}
                            >
                                {errorCount > 0 && (
                                    <span className="flex items-center gap-1.5 shrink-0">
                                        <span className="w-2 h-2 rounded-full" style={{backgroundColor: ALERT_COLOR.error}}/>
                                        {errorCount} error{errorCount === 1 ? "" : "s"}
                                    </span>
                                )}
                                {adjustedCount > 0 && (
                                    <span className="flex items-center gap-1.5 shrink-0">
                                        <span className="w-2 h-2 rounded-full" style={{backgroundColor: ALERT_COLOR.update}}/>
                                        {adjustedCount} moved automatically
                                    </span>
                                )}
                                <ChevronDown size={14} aria-hidden
                                             className={`shrink-0 transition-transform ${showIssues ? "rotate-180" : ""}`}/>
                                <span className="sr-only">{showIssues ? "Hide details" : "Show details"}</span>
                            </button>
                        ) : null}
                        <span className="flex-1"/>
                        {inactiveCount > 0 && (
                            <Tooltip label={showInactive
                                ? "Hide the placements of monitors that are not connected or not next to the server"
                                : "Show the placements of monitors that are not connected or not next to the server"}>
                                <button
                                    type="button"
                                    aria-label={inactiveLabel}
                                    aria-pressed={showInactive}
                                    onClick={() => setShowInactive(!showInactive)}
                                    className="flex items-center gap-1.5 shrink-0 px-2 py-1 rounded-md text-xs font-medium transition-all cursor-pointer hover:scale-105 active:scale-95 focus-visible:outline focus-visible:outline-2"
                                    style={{
                                        backgroundColor: showInactive ? "var(--app-primary)" : "var(--app-secondary)",
                                        color: showInactive ? "#ffffff" : "var(--app-text-muted)",
                                        outlineColor: "var(--app-primary-light)",
                                    }}
                                >
                                    {showInactive
                                        ? <Eye size={14} aria-hidden data-icon="eye"/>
                                        : <EyeOff size={14} aria-hidden data-icon="eye-off"/>}
                                    <span>{inactiveCount} inactive</span>
                                </button>
                            </Tooltip>
                        )}
                    </div>
                    {alerting.length > 0 && showIssues && (
                        <ul id="layout-issues" aria-label="Layout issues"
                            className="flex flex-col gap-1 min-w-0 max-h-28 overflow-y-auto px-3 pb-2">
                            {alerting.map((i) => {
                                const level = alertOfState(i.state)!;
                                const who = clients.find((c) => c.uid === i.client_uid)?.name || i.client_uid;
                                const text = `${who}: ${i.message}${i.state === "adjusted" ? " (moved automatically)" : ""}`;
                                return (
                                    <li key={`${i.client_uid}:${i.client_monitor_id}:${i.kind}`} className="flex items-center gap-2" title={text}>
                                        <span className="w-2 h-2 rounded-full shrink-0"
                                              style={{backgroundColor: ALERT_COLOR[level]}}/>
                                        <span className="truncate">{text}</span>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
            )}

            {initialised && <MonitorGeometryEditor
                targets={targets}
                reference={effectiveMonitors.find((m) => m.is_primary) ?? effectiveMonitors[0]}
                onApply={editGeometry}
            />}
            {serverOverlap && <p role="alert" className="text-sm">Server monitor rectangles overlap.</p>}

            <div
                ref={editorAreaRef}
                className="flex-1 flex overflow-hidden rounded-xl shadow-sm"
                style={{
                    minHeight: 0,
                    backgroundColor: "var(--app-card-bg)",
                }}
            >
                {!initialised ? (
                    <div
                        className="m-auto text-sm font-medium"
                        style={{ color: "var(--app-text-muted)" }}
                    >
                        Waiting for layout…
                    </div>
                ) : (
                    <LayoutEditor
                        serverMonitors={workspaceMonitors}
                        clients={clients}
                        placements={placements}
                        showInactive={showInactive}
                        preselectClientUid={preselectClientUid}
                        waitingForClientMonitors={waitingForClientMonitors}
                        onChange={editPlacements}
                        onValidityChange={(ok) => setValid(ok)}
                        height={editorAreaHeight === null
                            ? undefined
                            : Math.max(200, editorAreaHeight - EDITOR_PADDING_Y)}
                    />
                )}
            </div>
        </div>
    );
}

export const LAYOUT_EDITOR_EVENTS = {
    INIT: LAYOUT_INIT_EVENT,
    READY: LAYOUT_READY_EVENT,
    SAVE: LAYOUT_SAVE_EVENT,
    CANCEL: LAYOUT_CANCEL_EVENT,
};
