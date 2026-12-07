import { useState } from 'react';
import { useI18n } from '../i18n';
import './flow-endpoints.css';

type Props = {
  options: { id: string; name: string }[];
  sourceName: string; targetName: string;
  sourceLabel: string; targetLabel: string;
  initialSource: string; initialTarget: string;
  disabled?: boolean;
};

/** Form-local endpoint draft; reversal is not a configuration write. */
export default function FlowEndpoints({ options, sourceName, targetName, sourceLabel, targetLabel, initialSource, initialTarget, disabled = false }: Props) {
  const { t } = useI18n();
  const [endpoints, setEndpoints] = useState({ source: initialSource, target: initialTarget });
  const choices = <><option value="" disabled>{t("Select a process")}</option>{options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</>;
  return <div className="flow-endpoints">
    <label>{sourceLabel}<select name={sourceName} aria-label={sourceLabel} required value={endpoints.source} onChange={event => setEndpoints({ ...endpoints, source: event.target.value })}>{choices}</select></label>
    <button className="flow-reverse" type="button" title={t("Swap the source and target without saving.")} disabled={disabled || !endpoints.source || !endpoints.target || endpoints.source === endpoints.target} onClick={() => setEndpoints(current => ({ source: current.target, target: current.source }))}>
      <span aria-hidden="true">⇄</span> {t("Reverse direction")}
    </button>
    <label>{targetLabel}<select name={targetName} aria-label={targetLabel} required value={endpoints.target} onChange={event => setEndpoints({ ...endpoints, target: event.target.value })}>{choices}</select></label>
  </div>;
}
