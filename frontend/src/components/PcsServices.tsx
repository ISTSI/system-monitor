import { useI18n } from '../i18n';
import { pcsServices } from '../pcs-services';
import type { Config } from '../topology';

export default function PcsServices({ config, canMonitor, onHistory, onMonitor }: {
  config: Config; canMonitor: boolean;
  onHistory: (ids: string[]) => void; onMonitor: (ids: string[]) => void;
}) {
  const { t } = useI18n();
  const services = pcsServices(config);
  if (!services.length) return null;
  return <details className="process-details pcs-services">
    <summary>{t("PCS logical services")} ({services.length})</summary>
    <p className="muted">{t("Configured node sources, not current running locations. Local log files are collected separately; existing access and collection limits apply.")}</p>
    <ul>{services.map(service => <li key={service.key}>
      <strong>{service.resource}</strong> <span className="pill">{service.cluster}</span>
      <p>{service.sources.map(source => source.host).join(', ')}</p>
      <div className="history-entry">
        <button onClick={() => onHistory(service.sources.map(source => source.id))}>{t("Inspect service on all configured nodes")}</button>
        <button disabled={!canMonitor} onClick={() => onMonitor(service.sources.map(source => source.id))}>{t("Monitor service on all configured nodes")}</button>
      </div>
    </li>)}</ul>
  </details>;
}
