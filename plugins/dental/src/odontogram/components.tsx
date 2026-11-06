/** @jsxImportSource @yggdrasil/plugin-api */
/**
 * The odontogram's components: the reader's control (`input`), the read-only chart (`display`),
 * the wizard's editor (`configEditor`) and the bundled guide figure. React, React Aria (through the
 * design system) and React Intl are the app's, from `host()`.
 *
 * Styles: the app ships CSS only for the utility classes it uses itself, so the plugin lays out
 * with inline styles over the design system's tokens (`var(--ygg-…)`), with logical properties
 * only, and leaves every control's look to the design system's components.
 */
import type { ConfigEditorProps, DisplayProps, InputProps } from "@yggdrasil/plugin-api";
import { fileUrl, host } from "@yggdrasil/plugin-api/author";
import type { CSSProperties, KeyboardEvent, ReactElement } from "react";
import { useT } from "../i18n.ts";
import { messages } from "../messages.ts";
import {
  chartRows,
  DENTITIONS,
  type Dentition,
  inChartOrder,
  type Tooth,
  teethOf,
} from "../teeth.ts";
import { quadrantMessage, STATUS_COLORS, STATUS_MARKS, STATUS_MESSAGES } from "./labels.ts";
import {
  fillUncharted,
  fits,
  type OdontogramBody,
  type OdontogramConfig,
  STATUSES,
  statusItem,
  type ToothStatus,
  withTooth,
} from "./model.ts";

const small: CSSProperties = { fontSize: "var(--ygg-text-12)", color: "var(--ygg-fg-muted)" };
const column: CSSProperties = { display: "flex", flexDirection: "column", gap: "0.5rem" };

/** The value of the status radio group for "not charted". */
const NONE = "none";

/**
 * One half of a chart row (one quadrant): a toggle group, so arrow keys move between its teeth
 * and the tooth chosen is announced as selected. One tooth is chosen in the whole chart.
 */
function Quadrant(props: {
  teeth: readonly Tooth[];
  value: OdontogramBody | undefined;
  selected: Tooth | null;
  onSelect: (tooth: Tooth | null) => void;
  disabled: boolean | undefined;
}) {
  const { ToggleButtonGroup, ToggleButton } = host().ui;
  const { t } = useT();
  const { teeth, value, selected, onSelect, disabled } = props;
  return (
    <ToggleButtonGroup
      label={t(quadrantMessage(teeth))}
      selectionMode="single"
      selectedKeys={selected !== null && teeth.includes(selected) ? [selected] : []}
      onSelectionChange={(keys) => {
        const [key] = [...keys];
        onSelect(key === undefined ? null : String(key));
      }}
      isDisabled={disabled}
    >
      {teeth.map((tooth) => {
        const status = value?.teeth[tooth];
        return (
          <ToggleButton
            key={tooth}
            id={tooth}
            aria-label={
              status
                ? t(messages.toothStatus, { tooth, status: t(STATUS_MESSAGES[status]) })
                : t(messages.tooth, { tooth })
            }
            style={{
              blockSize: "auto",
              minInlineSize: "2.25rem",
              paddingBlock: "0.125rem",
              paddingInline: "0.25rem",
              flexDirection: "column",
              gap: 0,
            }}
          >
            <span data-tooth={tooth} style={{ fontVariantNumeric: "tabular-nums" }}>
              {tooth}
            </span>
            <span
              aria-hidden
              style={{
                fontSize: "var(--ygg-text-12)",
                minBlockSize: "1rem",
                fontWeight: 600,
                color: status ? STATUS_COLORS[status] : "var(--ygg-fg-muted)",
              }}
            >
              {status ? t(STATUS_MARKS[status]) : "·"}
            </span>
          </ToggleButton>
        );
      })}
    </ToggleButtonGroup>
  );
}

/** The chart's rows and the sides of the patient above them. */
function Chart(props: { dentition: Dentition; render: (teeth: readonly Tooth[]) => ReactElement }) {
  const { t } = useT();
  return (
    // The chart is anatomy, not text: the patient's right stays on the reader's left whatever the
    // language's direction, so it keeps left-to-right order.
    <div dir="ltr" style={{ display: "grid", gap: "0.25rem", justifyItems: "center" }}>
      <div
        style={{ ...small, display: "flex", inlineSize: "100%", justifyContent: "space-between" }}
      >
        <span>{t(messages.patientRight)}</span>
        <span>{t(messages.patientLeft)}</span>
      </div>
      {chartRows(props.dentition).map((row) => (
        <div
          key={row.id}
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: "0.75rem",
            paddingBlockEnd: row.id === "upper-deciduous" || row.id === "upper" ? "0.25rem" : 0,
            borderBlockEnd:
              row.id === "upper-deciduous" ||
              (row.id === "upper" && props.dentition === "permanent")
                ? "1px dashed var(--ygg-line-strong)"
                : undefined,
          }}
        >
          {props.render(row.right)}
          <span aria-hidden style={{ borderInlineStart: "1px dashed var(--ygg-line-strong)" }} />
          {props.render(row.left)}
        </div>
      ))}
    </div>
  );
}

/**
 * The reader's control: an odontogram of the task's dentition. Choose a tooth (click, or Tab to a
 * quadrant and arrow keys), then its status in the radio group below; on a tooth, the digits set
 * its status directly and 0 clears it. Every change is reported, and the app autosaves it.
 */
export function OdontogramInput(props: InputProps<OdontogramBody, OdontogramConfig>) {
  const { react, ui } = host();
  const { RadioGroup, Radio, Button } = ui;
  const { t } = useT();
  const { config, value, onChange, label, required, disabled, errorMessage, onItemFocus } = props;
  const [selected, setSelected] = react.useState<Tooth | null>(null);
  // The host's digits on the task panel then apply to the chosen tooth (plugin API 1.10.0).
  const select = (tooth: Tooth | null) => {
    setSelected(tooth);
    onItemFocus?.(tooth ?? undefined);
  };
  const statuses = config.statuses.map((status) => status.id);
  const set = (tooth: Tooth, status: ToothStatus | undefined) =>
    onChange(withTooth(value, tooth, status));
  const charted = value ? Object.keys(value.teeth).length : 0;

  const onKeyDown = (event: KeyboardEvent<HTMLFieldSetElement>) => {
    if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!/^[0-9]$/.test(event.key)) return;
    const target = event.target as HTMLElement;
    const tooth = target.querySelector?.("[data-tooth]")?.getAttribute("data-tooth");
    if (!tooth) return; // Digits elsewhere (the status radios) are the panel's.
    event.preventDefault();
    event.stopPropagation();
    const digit = Number(event.key);
    if (digit === 0) return set(tooth, undefined);
    const status = statuses[digit - 1];
    if (status !== undefined && fits(tooth, status)) set(tooth, status);
  };

  return (
    // The chart's controls are fully operable without the digits: they are a shortcut.
    <fieldset
      onKeyDown={onKeyDown}
      style={{ ...column, border: 0, margin: 0, padding: 0, minInlineSize: 0 }}
      data-guide="dental-odontogram"
    >
      <legend style={{ fontWeight: 500, padding: 0, marginBlockEnd: "0.5rem" }}>
        {label}
        {required && <span aria-hidden> *</span>}
      </legend>
      <span style={small}>{t(messages.pickTooth, { count: Math.min(statuses.length, 9) })}</span>
      <Chart
        dentition={config.dentition}
        render={(teeth) => (
          <Quadrant
            key={teeth[0]}
            teeth={teeth}
            value={value}
            selected={selected}
            onSelect={select}
            disabled={disabled}
          />
        )}
      />
      {selected !== null && (
        <RadioGroup
          label={t(messages.statusOf, { tooth: selected })}
          value={value?.teeth[selected] ?? NONE}
          onChange={(picked) =>
            set(selected, picked === NONE ? undefined : (picked as ToothStatus))
          }
          isDisabled={disabled}
          data-guide="dental-odontogram-status"
        >
          <Radio value={NONE}>{t(messages.notCharted)}</Radio>
          {statuses
            .filter((status) => fits(selected, status))
            .map((status) => (
              <Radio key={status} value={status}>
                {t(STATUS_MESSAGES[status])}
              </Radio>
            ))}
        </RadioGroup>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.5rem" }}>
        <span style={small}>
          {charted > 0 ? t(messages.charted, { count: charted }) : t(messages.noneCharted)}
        </span>
        {statuses.includes("present") && charted < teethOf(config.dentition).length && (
          <Button
            variant="secondary"
            isDisabled={disabled}
            onPress={() => onChange(fillUncharted(value, config, "present"))}
          >
            {t(messages.fillRest, { status: t(STATUS_MESSAGES.present) })}
          </Button>
        )}
      </div>
      {errorMessage !== undefined && (
        <span style={{ fontSize: "var(--ygg-text-12)", color: "var(--ygg-error-fg)" }}>
          {errorMessage}
        </span>
      )}
      <ChartGuide />
    </fieldset>
  );
}

/** The answer, read only: a compact chart of the charted teeth and each status's teeth as text. */
export function OdontogramDisplay({
  config,
  value,
}: DisplayProps<OdontogramBody, OdontogramConfig>) {
  const { t, intl } = useT();
  const cell: CSSProperties = {
    display: "inline-flex",
    flexDirection: "column",
    alignItems: "center",
    minInlineSize: "1.5rem",
    fontSize: "var(--ygg-text-12)",
    border: "1px solid var(--ygg-line)",
    borderRadius: "var(--ygg-radius-control)",
  };
  return (
    <div style={column} data-guide="dental-odontogram-display">
      <div aria-hidden>
        <Chart
          dentition={config.dentition}
          render={(teeth) => (
            <span key={teeth[0]} style={{ display: "inline-flex", gap: "1px" }}>
              {teeth.map((tooth) => {
                const status = value.teeth[tooth];
                return (
                  <span key={tooth} style={cell}>
                    <span style={{ color: "var(--ygg-fg-muted)" }}>{tooth}</span>
                    <span
                      style={{ fontWeight: 600, color: status ? STATUS_COLORS[status] : undefined }}
                    >
                      {status ? t(STATUS_MARKS[status]) : "·"}
                    </span>
                  </span>
                );
              })}
            </span>
          )}
        />
      </div>
      <ul style={{ margin: 0, paddingInlineStart: "1rem" }}>
        {STATUSES.map((status) => {
          const teeth = inChartOrder(
            Object.keys(value.teeth).filter((tooth) => value.teeth[tooth] === status),
          );
          if (teeth.length === 0) return null;
          return (
            <li key={status}>
              {t(STATUS_MESSAGES[status])}: {intl.formatList(teeth, { type: "unit" })}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Which teeth the chart shows: shared by both types' editors. */
export function DentitionPicker(props: {
  value: Dentition;
  onChange: (dentition: Dentition) => void;
}) {
  const { RadioGroup, Radio } = host().ui;
  const { t } = useT();
  const names: Record<Dentition, string> = {
    permanent: t(messages.dentitionPermanent),
    deciduous: t(messages.dentitionDeciduous),
    mixed: t(messages.dentitionMixed),
  };
  return (
    <RadioGroup
      label={t(messages.dentition)}
      description={t(messages.dentitionHelp)}
      value={props.value}
      onChange={(picked) => props.onChange(picked as Dentition)}
      data-guide="dental-dentition"
    >
      {DENTITIONS.map((dentition) => (
        <Radio key={dentition} value={dentition}>
          {names[dentition]}
        </Radio>
      ))}
    </RadioGroup>
  );
}

/**
 * The wizard's editor: the dentition and the statuses readers may record. A status keeps its
 * guideline and example images while it stays; the host's guideline cards edit those.
 */
export function OdontogramEditor({ value, onChange }: ConfigEditorProps<OdontogramConfig>) {
  const { CheckboxGroup, Checkbox } = host().ui;
  const { t } = useT();
  const kept = new Map(value.statuses.map((status) => [status.id, status]));
  return (
    <div style={column}>
      <DentitionPicker
        value={value.dentition}
        onChange={(dentition) => onChange({ ...value, dentition })}
      />
      <CheckboxGroup
        label={t(messages.statuses)}
        description={t(messages.statusesHelp)}
        value={value.statuses.map((status) => status.id)}
        onChange={(picked) =>
          onChange({
            ...value,
            // In the catalog's order, each keeping what the config held for it.
            statuses: STATUSES.filter((id) => picked.includes(id)).map(
              (id) => kept.get(id) ?? statusItem(id),
            ),
          })
        }
        data-guide="dental-statuses"
      >
        {STATUSES.map((status) => (
          <Checkbox key={status} value={status}>
            {t(STATUS_MESSAGES[status])}
          </Checkbox>
        ))}
      </CheckboxGroup>
      <ChartGuide />
    </div>
  );
}

/** The package's figure of how FDI numbers the teeth (`files/fdi-chart.svg`). */
export const GUIDE_FIGURE = "fdi-chart.svg";

/**
 * How FDI numbers the teeth: the package's figure (`GUIDE_FIGURE`, served from the app's origin
 * and checked against its integrity by the host, plugin API 1.10.0), or the same figure drawn as
 * inline SVG on a host that gives no files (before 1.10.0, or a test's).
 */
export function ChartGuide() {
  const { t } = useT();
  const url = fileUrl(GUIDE_FIGURE);
  if (url !== undefined) {
    return (
      <details data-guide="dental-guide">
        <summary style={{ cursor: "default" }}>{t(messages.guideTitle)}</summary>
        <div style={{ ...column, paddingBlockStart: "0.5rem" }}>
          <span style={small}>{t(messages.guideText)}</span>
          <img
            src={url}
            alt={t(messages.guideFigure)}
            style={{ inlineSize: "100%", maxInlineSize: "28rem" }}
            data-guide="dental-guide-figure"
          />
        </div>
      </details>
    );
  }
  const arch = (y: number, flip: boolean) =>
    Array.from({ length: 16 }, (_, index) => {
      const x = 20 + index * 22;
      const fromMid = index < 8 ? 8 - index : index - 7;
      const quadrant = flip ? (index < 8 ? 4 : 3) : index < 8 ? 1 : 2;
      return (
        <g key={`${y}-${index}`}>
          <rect
            x={x}
            y={y}
            width={18}
            height={22}
            rx={5}
            fill="var(--ygg-surface)"
            stroke="var(--ygg-line-strong)"
          />
          <text
            x={x + 9}
            y={y + 15}
            textAnchor="middle"
            fontSize={9}
            fill="var(--ygg-fg)"
          >{`${quadrant}${fromMid}`}</text>
        </g>
      );
    });
  return (
    <details data-guide="dental-guide">
      <summary style={{ cursor: "default" }}>{t(messages.guideTitle)}</summary>
      <div style={{ ...column, paddingBlockStart: "0.5rem" }}>
        <span style={small}>{t(messages.guideText)}</span>
        <svg
          role="img"
          aria-label={t(messages.guideFigure)}
          viewBox="0 0 392 92"
          style={{ inlineSize: "100%", maxInlineSize: "28rem", direction: "ltr" }}
        >
          {arch(8, false)}
          <line x1={196} y1={2} x2={196} y2={90} stroke="var(--ygg-error)" strokeDasharray="3 3" />
          <line x1={10} y1={46} x2={382} y2={46} stroke="var(--ygg-line-strong)" />
          {arch(60, true)}
        </svg>
      </div>
    </details>
  );
}
