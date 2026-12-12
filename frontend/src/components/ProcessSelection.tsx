import { useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { Icon } from './Common';

type Props = {
  title: string;
  processes: { id: string; label: string }[];
  selectedIds: string[];
  disabled: boolean;
  onToggle: (id: string, checked: boolean) => void;
  help?: string;
};

export default function ProcessSelection({ title, processes, selectedIds, disabled, onToggle, help }: Props) {
  const { t } = useI18n();
  const [showAll, setShowAll] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const selected = new Set(selectedIds);
  const visible = showAll ? processes : processes.filter(process => selected.has(process.id));
  const action = t(showAll ? 'Show only selected processes' : 'Show all configured processes');

  return <fieldset className="history-processes" aria-label={title} disabled={disabled}>
    <legend><span className="process-selection-heading"><span>{title}</span>
      <button ref={toggle} type="button" className="process-selection-toggle" title={action} aria-label={action} aria-pressed={showAll} onClick={() => setShowAll(current => !current)}>
        <Icon kind={showAll ? 'eye-off' : 'eye'} />
      </button>
    </span></legend>
    <div className="process-selection-list">
      {help && <p className="muted">{help}</p>}
      {visible.length ? visible.map(process => <label className="checkbox-label" title={process.id} key={process.id}>
        <input type="checkbox" data-process-id={process.id} checked={selected.has(process.id)} onChange={event => {
          if (!showAll && !event.target.checked) toggle.current?.focus({ preventScroll: true });
          onToggle(process.id, event.target.checked);
        }} />
        <span>{process.label}</span>
      </label>) : <p className="muted">{t(processes.length ? 'No processes selected. Use the eye icon to show all processes.' : 'This system has no configured processes.')}</p>}
    </div>
  </fieldset>;
}
