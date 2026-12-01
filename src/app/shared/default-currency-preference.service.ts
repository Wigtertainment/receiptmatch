import { Injectable, signal, type Signal, type WritableSignal } from '@angular/core';

const storageKey: string = 'receiptmatch.default-currency';

@Injectable({ providedIn: 'root' })
export class DefaultCurrencyPreferenceService {
	readonly currencyCodes: string[] = Intl.supportedValuesOf('currency');
	private readonly savedCurrency: WritableSignal<string | null> = signal(this.readCurrency());
	readonly currency: Signal<string | null> = this.savedCurrency.asReadonly();

	saveCurrency(currency: string | null): void {
		if (currency === null) {
			localStorage.removeItem(storageKey);
		} else {
			localStorage.setItem(storageKey, currency);
		}
		this.savedCurrency.set(currency);
	}

	private readCurrency(): string | null {
		try {
			const currency: string | null = localStorage.getItem(storageKey);
			return currency && this.currencyCodes.includes(currency) ? currency : null;
		} catch {
			return null;
		}
	}
}
