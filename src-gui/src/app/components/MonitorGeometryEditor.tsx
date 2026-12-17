import {useState} from "react";
import type {MonitorInfo, WorkspaceBox} from "../api/Interface";
import {monitorAsRect, type Rect} from "../commons/layout";

export interface GeometryTarget {
    key: string;
    label: string;
    monitor: MonitorInfo;
    rect: Rect;
}

interface Props {
    targets: GeometryTarget[];
    reference?: MonitorInfo;
    onApply: (target: GeometryTarget, box: WorkspaceBox | null) => void;
}

export function MonitorGeometryEditor({targets, reference, onApply}: Props) {
    const [selected, setSelected] = useState("");
    const target = targets.find((m) => m.key === selected) ?? targets[0];
    if (!target) return null;

    return (
        <details className="shrink-0 rounded-lg px-2 py-1 text-sm">
            <summary className="cursor-pointer">Monitor size and position</summary>
            <div className="flex flex-wrap gap-2 items-end pt-2">
                <label className="grid gap-1">
                    Monitor
                    <select className="rounded border bg-transparent p-1" value={target.key}
                            onChange={(e) => setSelected(e.target.value)}>
                        {targets.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
                    </select>
                </label>
                <GeometryForm key={JSON.stringify([target.key, target.rect])}
                              target={target} reference={reference} onApply={onApply}/>
            </div>
        </details>
    );
}

function GeometryForm({target, reference, onApply}: Omit<Props, "targets"> & {target: GeometryTarget}) {
    const [mode, setMode] = useState("workspace");
    const [x, setX] = useState(String(target.rect.x));
    const [y, setY] = useState(String(target.rect.y));
    const [width, setWidth] = useState(String(target.rect.width));
    const [height, setHeight] = useState(String(target.rect.height));
    const [inches, setInches] = useState("");
    const [percent, setPercent] = useState("100");
    const native = monitorAsRect(target.monitor);
    const detected = target.monitor.physical_size_mm;

    function numberField(label: string, value: string, update: (next: string) => void) {
        return (
            <label className="grid gap-1">
                {label}
                <input className="w-24 rounded border bg-transparent p-1" type="number" step="any"
                       value={value} onChange={(e) => update(e.target.value)}/>
            </label>
        );
    }

    let w = Number(width);
    let h = Number(height);
    if (mode === "diagonal") {
        const ratio = Number(inches) * 25.4 / Math.hypot(native.width, native.height);
        [w, h] = [native.width * ratio, native.height * ratio];
    } else if (mode === "detected" && detected) {
        [w, h] = detected;
    } else if (mode === "scale") {
        const scale = Number(percent) / 100;
        [w, h] = [native.width * scale, native.height * scale];
    } else if (mode === "physical") {
        if (width === "") w = h * native.width / native.height;
        if (height === "") h = w * native.height / native.width;
    }
    if (mode !== "workspace" && mode !== "scale") {
        const size = reference?.physical_size_mm;
        const basis = reference?.workspace ??
            (reference && [reference.min_x, reference.min_y, reference.max_x, reference.max_y]);
        const scaleX = size && basis ? (basis[2] - basis[0]) / size[0] : 96 / 25.4;
        const scaleY = size && basis ? (basis[3] - basis[1]) / size[1] : scaleX;
        w *= scaleX;
        h *= scaleY;
    }
    const left = Number(x);
    const top = Number(y);
    const box: WorkspaceBox = [left, top, left + Math.round(w), top + Math.round(h)];
    const valid = x !== "" && y !== "" && Math.round(w) > 0 && Math.round(h) > 0
        && box.every((n) => Number.isInteger(n) && Math.abs(n) <= 1_000_000);

    return (
        <>
            <label className="grid gap-1">
                Size source
                <select className="rounded border bg-transparent p-1" value={mode} onChange={(e) => {
                    setMode(e.target.value);
                    const mm = e.target.value === "physical";
                    setWidth(mm ? String(detected?.[0] ?? "") : String(target.rect.width));
                    setHeight(mm ? String(detected?.[1] ?? "") : String(target.rect.height));
                }}>
                    <option value="workspace">Workspace units</option>
                    <option value="scale">Scale from OS size (%)</option>
                    <option value="physical">Width and height (mm)</option>
                    <option value="diagonal">Diagonal (inches)</option>
                    {detected && <option value="detected">Detected ({detected[0]} × {detected[1]} mm)</option>}
                </select>
            </label>
            {mode === "diagonal" && numberField("Diagonal (inches)", inches, setInches)}
            {mode === "scale" && numberField("Scale (%)", percent, setPercent)}
            {(mode === "physical" || mode === "workspace") && <>
                {numberField(mode === "physical" ? "Width (mm)" : "Width", width, setWidth)}
                {numberField(mode === "physical" ? "Height (mm)" : "Height", height, setHeight)}
            </>}
            {numberField("Workspace X", x, setX)}
            {numberField("Workspace Y", y, setY)}
            <button type="button" className="rounded border px-2 py-1 disabled:opacity-50"
                    disabled={!valid} onClick={() => onApply(target, box)}>Apply geometry</button>
            <button type="button" className="rounded border px-2 py-1"
                    onClick={() => onApply(target, null)}>Use OS geometry</button>
        </>
    );
}
