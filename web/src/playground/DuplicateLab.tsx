import { useState } from 'react';
import { Badge, Button, Card, Field, Input, Notice, Select } from '../components/ui';
import { ingestEvent, type Registry } from './registry';
import { DEMO_SOURCES } from './samples';
import { replayKey } from './signature';
import { SimBanner } from './ui';

/** The one captured signed request the lab replays; its signed timestamp never changes. */
const LAB_SIGNED_AT = 1_800_000_000;

interface LogRow {
  n: number;
  sourceId: string;
  deliveryId: string;
  result: string;
  tone: 'success' | 'warn' | 'danger';
}

export function DuplicateLab({
  registry,
  onRegistry,
  clockMs,
  onAdvance,
}: {
  registry: Registry;
  onRegistry: (r: Registry) => void;
  clockMs: number;
  onAdvance: () => void;
}) {
  const [sourceId, setSourceId] = useState<string>('github');
  const [deliveryId, setDeliveryId] = useState('dlv-demo-0001');
  const [payloadSeq, setPayloadSeq] = useState(0);
  const [log, setLog] = useState<LogRow[]>([]);

  const send = async (id: string | undefined, src = sourceId, seq = payloadSeq): Promise<void> => {
    const source = DEMO_SOURCES.find((s) => s.id === src);
    if (source === undefined) return;
    const payload = seq === 0 ? '{"demo":true}' : `{"demo":true,"n":${seq}}`;
    const key = source.dedupeIdenticalPayloads
      ? await replayKey(payload, source.scheme === 'timestamped' ? LAB_SIGNED_AT : undefined)
      : null;
    const out = ingestEvent(
      registry,
      {
        sourceId: src,
        deliveryId: id,
        deliveryIdHeader: source.deliveryIdHeader,
        replayKey: key,
        payload,
        headers: {},
        targets: source.targets,
      },
      clockMs,
    );
    onAdvance();
    if (!out.ok) {
      setLog((l) => [
        ...l,
        {
          n: l.length + 1,
          sourceId: src,
          deliveryId: id ?? '(none)',
          result: `400 ${out.code} · ${out.error}`,
          tone: 'danger',
        },
      ]);
      return;
    }
    onRegistry(out.registry);
    const o = out.outcome;
    setLog((l) => [
      ...l,
      o.status === 'duplicate'
        ? {
            n: l.length + 1,
            sourceId: src,
            deliveryId: id ?? '(none)',
            result: `200 duplicate · nothing stored (matches ${o.existingEventId} by delivery ID or signed payload)`,
            tone: 'warn',
          }
        : {
            n: l.length + 1,
            sourceId: src,
            deliveryId: o.deliveryId,
            result: `202 accepted · ${o.eventId}${o.generatedId ? ' · ID was generated' : ''}`,
            tone: 'success',
          },
    ]);
  };

  const nextId = (): string => {
    const m = /^(.*?)(\d+)$/.exec(deliveryId);
    return m ? `${m[1]}${String(Number(m[2]) + 1).padStart(m[2]!.length, '0')}` : `${deliveryId}-2`;
  };

  return (
    <div className="space-y-4">
      <SimBanner>
        Local simulated event registry. Production deduplication is a pair of unique constraints,
        (source, delivery ID) and (source, replay key), inside the PostgreSQL transaction, not this
        list. Every send replays the same signed payload, so a changed delivery ID is still a
        duplicate, and a missing one is rejected.
      </SimBanner>
      <div className="grid gap-4 lg:grid-cols-[22rem_1fr]">
        <Card title="Send a delivery">
          <div className="space-y-3">
            <Field label="Source">
              {(id) => (
                <Select
                  id={id}
                  value={sourceId}
                  onChange={(e) => {
                    setSourceId(e.target.value);
                  }}
                >
                  {DEMO_SOURCES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.id}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Provider delivery ID" hint="Header value such as X-GitHub-Delivery">
              {(id) => (
                <Input
                  id={id}
                  value={deliveryId}
                  onChange={(e) => {
                    setDeliveryId(e.target.value);
                  }}
                  className="font-mono"
                />
              )}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                onClick={() => {
                  void send(deliveryId);
                }}
              >
                Send
              </Button>
              <Button
                onClick={() => {
                  void send(deliveryId);
                }}
              >
                Send same ID again
              </Button>
              <Button
                onClick={() => {
                  const n = nextId();
                  setDeliveryId(n);
                  void send(n);
                }}
              >
                Send with a new ID
              </Button>
              <Button
                onClick={() => {
                  const n = nextId();
                  setDeliveryId(n);
                  void send(n, sourceId, payloadSeq + 1);
                  setPayloadSeq(payloadSeq + 1);
                }}
              >
                New ID and new payload
              </Button>
              <Button
                onClick={() => {
                  void send(undefined);
                }}
              >
                Send without an ID
              </Button>
              <Button
                onClick={() => {
                  const other = sourceId === 'github' ? 'payments' : 'github';
                  void send(deliveryId, other);
                }}
              >
                Same ID, other source
              </Button>
            </div>
            <Button
              variant="ghost"
              onClick={() => {
                setLog([]);
                onRegistry({ events: [], seq: 0 });
                setDeliveryId('dlv-demo-0001');
                setPayloadSeq(0);
              }}
            >
              Clear simulated events
            </Button>
          </div>
        </Card>
        <div className="space-y-4">
          <Card
            title="Request log"
            actions={
              <Badge tone="sim">
                {log.length} requests · {registry.events.length} stored
              </Badge>
            }
          >
            {log.length === 0 ? (
              <p className="text-sm text-muted">Send a delivery, then send the same ID again.</p>
            ) : (
              <ol className="space-y-2" aria-label="Duplicate detection log">
                {log.map((r) => (
                  <li key={r.n} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="font-mono text-xs text-muted">#{r.n}</span>
                    <span className="font-mono text-xs">
                      {r.sourceId}/{r.deliveryId}
                    </span>
                    <Badge tone={r.tone}>{r.result}</Badge>
                  </li>
                ))}
              </ol>
            )}
          </Card>
          <Notice>
            A repeated (source, delivery ID) pair, or a repeat of the same signed payload under any
            delivery ID, is acknowledged with <span className="font-mono">200 duplicate</span> and
            creates nothing, so retries and replays do not cause double processing. The delivery ID
            header is not signed, so changing it does not help a replay. The same ID under another
            source is a different event. A source that configures a delivery ID header rejects
            requests without it (<span className="font-mono">400 missing_delivery_id</span>); a
            source without one gets a generated ID flagged{' '}
            <span className="font-mono">generatedId</span>. Sources that repeat identical bodies on
            purpose can set <span className="font-mono">dedupeIdenticalPayloads: false</span>, at
            the cost of allowing replays until retention purges the body.
          </Notice>
        </div>
      </div>
    </div>
  );
}
