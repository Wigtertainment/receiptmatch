import type { PositionedSpan } from '../../src/shared/bank-import.js';

export interface IStatementColumn { text: string; left: number; right: number }

// A damaged table heading must not let rows inherit the layout of a neighboring table.
export function resemblesStatementHeader(text: string): boolean {
    const compact: string = text.replace(/\s+/g, '').toLowerCase();
    const amounts: number = compact.match(/moneyout|moneyin|credit|debit|balance/g)?.length ?? 0;
    return (compact.startsWith('date') && amounts > 0) || (amounts >= 2 && /description|details/.test(compact));
}

// PDF text runs can split anywhere within a label. Never split one run across columns or guess its bounds.
export function statementHeader(spans: PositionedSpan[], labels: string[]): IStatementColumn[] | null {
    const columns: IStatementColumn[] = [];
    let index: number = 0;
    for (const label of labels) {
        const left: number | undefined = spans[index]?.region.x;
        if (left === undefined || left <= (columns.at(-1)?.right ?? -1)) {
            return null;
        }
        let text: string = '';
        let right: number = left;
        while (index < spans.length && text.length < label.length) {
            const span: PositionedSpan = spans[index++];
            text += span.text.replace(/\s+/g, '');
            right = Math.max(right, span.region.x + span.region.width);
        }
        if (text.toLowerCase() !== label) {
            return null;
        }
        columns.push({ text, left, right });
    }
    return index === spans.length ? columns : null;
}
