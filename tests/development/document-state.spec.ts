import type { StoredBankImport } from "../../src/shared/workspace-import.js";
import type { StoredSupportingDocument } from "../../src/shared/workspace-documents.js";
import type { BankImportInput, PositionedSpan } from "../../src/shared/bank-import.js";
import type { DocumentSection } from "../../src/shared/supporting-document.js";
import type { IWorkspaceState } from "../../src/shared/protocol.js";
import type { IDocumentSnapshot } from "../../src/shared/protocol.js";
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { expect, test, type Locator, type Page, type ElectronApplication, type TestInfo, type PlaywrightWorkerOptions, type PlaywrightWorkerArgs, type PlaywrightTestOptions, type PlaywrightTestArgs } from '@playwright/test';
import { interpretSupportingDocument } from '../../electron/documents/interpret.js';
import { createWorkspace, newMetadata } from '../../electron/store.js';
import { documentRun, retainedBank, retainedDocument } from '../unit/document-fixtures.js';

type LocalOcrSpan = Pick<PositionedSpan, 'text' | 'region'> & Record<'method', 'local-ocr'>;
type DocumentAmount = DocumentSection['amounts'][number];

test('rescanning a folder shows new documents and an empty table for duplicates only', async (
	{ playwright }: PlaywrightTestArgs & PlaywrightTestOptions & PlaywrightWorkerArgs & PlaywrightWorkerOptions, testInfo: TestInfo
): Promise<void> => {
	const folder: string = testInfo.outputPath('receipts');
	await mkdir(folder, { recursive: true });
	async function writeReceipt(name: string): Promise<void> {
		const pdf: PDFDocument = await PDFDocument.create();
		pdf.addPage().drawText(`Invoice ${name}\nInvoice Date: 2032-05-20\nInvoice Total: EUR 73.25`);
		await writeFile(path.join(folder, name), await pdf.save());
	}
	await writeReceipt('a-original.pdf');
	const executablePath: unknown = (await import('electron')).default;
	if (typeof executablePath !== 'string') {
		throw new Error('Electron is unavailable.');
	}
	const app: ElectronApplication = await playwright._electron.launch({
		executablePath, args: ['.', '--hidden', '--disable-gpu', '--user-data-dir=' + testInfo.outputPath('profile')],
		env: { ...process.env, ELECTRON_START_URL: '' }, chromiumSandbox: true,
	});
	try {
		await app.evaluate(({ dialog, BrowserWindow }: typeof Electron.CrossProcessExports, folder: string): void => {
			BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
			dialog.showOpenDialog = async (): Promise<Electron.OpenDialogReturnValue> => Promise.resolve({ canceled: false, filePaths: [folder] });
			dialog.showMessageBox = async (): Promise<Electron.MessageBoxReturnValue> => Promise.resolve({ response: 1, checkboxChecked: false });
		}, folder);
		const page: Page = await app.firstWindow();
		await page.getByRole('button', { name: 'Create workspace', exact: true }).click();
		const sources: Locator = page.getByRole('region', { name: 'Supporting documents' });
		const chooseFolder: Locator = sources.getByRole('button', { name: 'Choose folder', exact: true });
		const reports: Locator = sources.locator('wig-accordion.report-details');
		await chooseFolder.click();
		await expect(reports.first().getByRole('cell', { name: 'a-original.pdf', exact: true })).toBeVisible();
		await writeReceipt('b-new.pdf');
		await chooseFolder.click();
		const updated: Locator = reports.nth(1).getByRole('table', { name: 'Files in receipts', exact: true });
		await expect(updated.getByRole('cell', { name: 'b-new.pdf', exact: true })).toBeVisible();
		await expect(updated.getByRole('cell', { name: 'a-original.pdf', exact: true })).toHaveCount(0);
		await updated.getByRole('button', { name: 'Show details for b-new.pdf', exact: true }).click();
		const details: Locator = page.getByRole('dialog', { name: 'b-new.pdf', exact: true });
		await expect(details).toBeVisible();
		await details.getByRole('button', { name: 'Close document details', exact: true }).click();
		await chooseFolder.click();
		const empty: Locator = reports.nth(2).getByRole('table', { name: 'Files in receipts', exact: true });
		await expect(empty.getByRole('cell')).toHaveText('No new documents were found during this scan.');
	} finally {
		await app.close();
	}
});

test('shows the same current receipt total in Sources and Match suggestions', async ({ playwright }: PlaywrightTestArgs & PlaywrightTestOptions & PlaywrightWorkerArgs & PlaywrightWorkerOptions, testInfo: TestInfo): Promise<void> => {
	const root: string = testInfo.outputPath('document-workspace');
	await mkdir(root, { recursive: true });
	const file: string = path.join(root, 'test.receiptmatch');
	const bank: StoredBankImport = retainedBank(root);
	bank.result.transactions[0].accountAmount.value.coefficient = '-11890';
	const receipt: StoredSupportingDocument = retainedDocument(root, 'Orchard-Workshop.pdf');
	const input: BankImportInput = receipt.result.input!;
	const ocr: (text: string, x: number, y: number, width?: number) => LocalOcrSpan =
		(text: string, x: number, y: number, width: number = 30): LocalOcrSpan => ({ text, region: { x, y, width, height: 16 }, method: 'local-ocr' as const });
	input.pages[0].spans = [
		ocr('Receipt', 40, 40),
		ocr('2', 35, 104), ocr('Lunch', 75, 103, 75), ocr('29.50', 400, 105, 46),
		ocr('1', 35, 127), ocr('Drinks', 75, 126, 75), ocr('19.20', 402, 129, 44),
		ocr('1', 35, 150), ocr('Dessert', 75, 150, 75), ocr('59.50', 402, 151, 44),
		ocr('Total', 90, 187, 50), ocr('08.20', 371, 189, 75),
		ocr('Food 9% 4.50', 90, 216, 190), ocr('All Taxes are Included', 90, 259, 220),
	];
	receipt.result = interpretSupportingDocument(input);
	const section: DocumentSection = receipt.result.sections[0];
	const total: DocumentAmount = section.amounts.find((field: DocumentAmount): boolean => field.role === 'billed-total')!;
	total.candidates = [{ coefficient: '820', currency: null, scale: 2 }];
	receipt.result.issues = [{ code: 'missing-currency', severity: 'warning', message: 'Missing currency', sectionId: section.sectionId,
		fieldId: total.id, field: total.role, evidence: total.evidence }];
	section.amounts = [total];
	await createWorkspace(file, newMetadata(), [bank], [documentRun(root, [receipt])], new Map([[bank.transactions[0].transactionId, receipt.id]]));

	const executablePath: unknown = (await import('electron')).default;
	if (typeof executablePath !== 'string') {
		throw new Error('Electron is unavailable.');
	}
	const app: ElectronApplication = await playwright._electron.launch({
		executablePath, args: ['.', '--hidden', '--disable-gpu', '--user-data-dir=' + path.join(root, 'profile')],
		env: { ...process.env, ELECTRON_START_URL: '' }, chromiumSandbox: true,
	});
	try {
		await app.evaluate(({ dialog, BrowserWindow }: typeof Electron.CrossProcessExports, workspace: string): void => {
			BrowserWindow.getAllWindows()[0].webContents.setBackgroundThrottling(false);
			dialog.showOpenDialog = async (): Promise<Electron.OpenDialogReturnValue> => Promise.resolve(({ canceled: false, filePaths: [workspace] }));
			dialog.showMessageBox = async (): Promise<Electron.MessageBoxReturnValue> => Promise.resolve(({ response: 1, checkboxChecked: false }));
		}, file);
		const page: Page = await app.firstWindow();
		await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
		const sources: Locator = page.getByRole('region', { name: 'Supporting documents' });
		const sourceRow: Locator = sources.getByRole('row', { name: /Orchard-Workshop/ });
		await expect(sourceRow).toContainText(/108[.,]20/);
		const nav: Locator = page.getByRole('navigation', { name: 'Workspace views' });
		const matches: Locator = page.getByRole('region', { name: 'Manual review' });
		await nav.getByRole('button', { name: 'Match suggestions' }).click();
		await expect(matches.getByText(/Document total.*108[.,]20/)).toBeVisible();
		await nav.getByRole('button', { name: 'Sources' }).click();

		await sourceRow.getByRole('button', { name: 'Show details for Orchard-Workshop.pdf' }).click();
		const drawer: Locator = page.getByRole('dialog', { name: 'Orchard-Workshop.pdf' });
		const field: Locator = drawer.locator('.document-field').filter({ has: page.getByText('Billed total', { exact: true }) });
		const summary: Locator = field.locator('.field-summary button');
		const correction: Locator = field.getByRole('button', { name: 'Correct value', exact: true });
		await expect(summary).toContainText(/108[.,]20/);
		await expect(summary).toHaveAttribute('aria-expanded', 'false');
		await expect(correction).toBeVisible();
		await summary.click();
		await expect(drawer.getByText('Original values', { exact: true })).toBeVisible();
		const evidence: Locator = field.locator('.field-evidence');
		await expect(evidence).not.toHaveAttribute('open');
		await expect(field.locator('.evidence-list')).toHaveCount(0);
		await evidence.locator(':scope > summary').press('Enter');
		await expect(evidence.locator('.raw-text').first()).toBeVisible();
		await expect(evidence.locator('.evidence-region').first()).toBeHidden();
		await evidence.getByText('Location in document', { exact: true }).first().press('Space');
		await expect(evidence.locator('.evidence-region').first()).toBeVisible();
		await summary.press('Enter');
		await expect(field.locator('.field-body')).toHaveCount(0);
		await summary.press('Space');
		await expect(evidence).not.toHaveAttribute('open');
		await expect(field.getByText('Original text', { exact: true })).toBeVisible();
		await page.setViewportSize({ width: 375, height: 812 });
		await expect(drawer).toBeVisible();
		const analysis: Locator = drawer.locator('app-document-analysis');
		expect(await analysis.evaluate((element: HTMLElement): boolean => element.scrollWidth <= element.clientWidth)).toBe(true);
		await page.setViewportSize({ width: 1440, height: 1000 });
		await expect.poll((): Promise<number> => drawer.evaluate((element: HTMLElement): number => element.getBoundingClientRect().width)).toBeGreaterThan(640);
		await expect.poll((): Promise<boolean> => field.evaluate((row: HTMLElement): boolean => {
			const label: DOMRect = row.querySelector('.field-summary')!.getBoundingClientRect();
			const actions: DOMRect = row.querySelector('.field-actions')!.getBoundingClientRect();
			return actions.left >= label.right - 1 && actions.top < label.bottom && actions.bottom > label.top;
		})).toBe(true);
		await summary.press('Enter');
		await expect(summary).toHaveAttribute('aria-expanded', 'false');
		await correction.click();
		await expect(summary).toHaveAttribute('aria-expanded', 'true');
		const editor: Locator = drawer.getByRole('region', { name: 'Correct document field' });
		await expect(editor.getByRole('heading')).toBeFocused();
		const decimal: string = await page.evaluate((): string => new Intl.NumberFormat().formatToParts(1.1).find((part: Intl.NumberFormatPart): boolean => part.type === 'decimal')?.value ?? '.');
		await editor.getByLabel('Amount', { exact: true }).fill('118' + decimal + '90');
		await editor.getByRole('button', { name: 'Apply correction' }).click();
		await expect(summary).toContainText(/118[.,]90.*Corrected/);
		await expect(editor.getByText('Correction applied to this workspace.')).toBeVisible();
		await drawer.getByRole('button', { name: 'Close document details', exact: true }).click();
		await expect(sourceRow).toContainText(/118[.,]90/);
		await nav.getByRole('button', { name: 'Match suggestions' }).click();
		await expect(matches.getByText(/Document total.*118[.,]90/)).toBeVisible();
		const stale: IDocumentSnapshot | null = await page.evaluate(async (): Promise<IDocumentSnapshot | null> => {
			const { workspace }: IWorkspaceState = await window.receiptmatch.command({ type: 'get-state' });
			return window.receiptmatch.documentSnapshot({ loadRevision: workspace!.loadRevision, revision: workspace!.matchRevision - 1 });
		});
		expect(stale).toBeNull();
	} finally {
		await app.close();
	}
});
