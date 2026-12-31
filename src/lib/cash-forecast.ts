import { isValidIsoDate } from './iso-date';

export type Commitment = {
  id: string; amount: string; direction: 'in' | 'out'; label: string; href: string;
  due: string | null; promise: string | null;
};

export function forecast(opening: string, asOf: string, days: 7 | 30 | 90,
  scenario: 'base' | 'conservative' | 'optimistic', sources: Commitment[]) {
  if (!isValidIsoDate(asOf) || !/^-?\d+$/.test(opening)) throw Error('invalid opening');
  const start = Date.parse(asOf);
  const dates = Array.from({ length: days }, (_, i) => new Date(start + i * 86400000).toISOString().slice(0, 10));
  const buckets = new Map(dates.map(date => [date, { in: BigInt(0), out: BigInt(0) }]));
  const seen = new Set<string>();
  const items = sources.map(source => {
    const { id, amount, due, promise, direction } = source;
    if (!id || seen.has(id) || !/^[1-9]\d*$/.test(amount) ||
        (due !== null && !isValidIsoDate(due)) || (promise !== null && !isValidIsoDate(promise))) throw Error('invalid commitment');
    seen.add(id);
    let expected = promise ?? due;
    const overdue = due !== null && due < asOf;
    if (direction === 'in' && scenario === 'conservative' && !promise) expected = null;
    if (expected && expected < asOf) expected = direction === 'out' || scenario === 'optimistic' ? asOf : null;
    const bucket = expected ? buckets.get(expected) : undefined;
    if (bucket) bucket[direction] += BigInt(amount);
    return { ...source, expected, overdue, included: !!bucket };
  });
  let balance = BigInt(opening), minimum = balance, minimumDate = asOf;
  let firstShortfall: string | null = balance < 0 ? asOf : null;
  const daily = Array.from(buckets, ([date, flow]) => {
    balance += flow.in - flow.out;
    if (balance < minimum) { minimum = balance; minimumDate = date; }
    if (balance < 0) firstShortfall ??= date;
    return { date, inflow: String(flow.in), outflow: String(flow.out), balance: String(balance) };
  });
  return { minimum: String(minimum), minimumDate, firstShortfall: firstShortfall as string | null, daily, items };
}
