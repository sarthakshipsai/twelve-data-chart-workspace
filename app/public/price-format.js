const locale = "en-US";
const standard = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const small = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 5 });
const fraction = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const fx = new Intl.NumberFormat(locale, { minimumFractionDigits: 5, maximumFractionDigits: 8 });
const yen = new Intl.NumberFormat(locale, { minimumFractionDigits: 3, maximumFractionDigits: 8 });
const tiny = new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 });

export function priceFormatter(instrument = {}) {
  const forex = /forex|physical currency/i.test(instrument.type || "");
  const pair = String(instrument.ticker || instrument.symbol || instrument.id || "").split(/[@:]/)[0];
  const fxFormat = pair.toUpperCase().endsWith("/JPY") ? yen : fx;
  return value => {
    if (!Number.isFinite(value)) return "—";
    const absolute = Math.abs(value);
    if (absolute && absolute < 1e-7) return tiny.format(value);
    if (forex) return fxFormat.format(value);
    return (absolute < 1 ? fraction : absolute < 10 ? small : standard).format(value);
  };
}

export function forexPipSize(instrument = {}) {
  const pair = String(instrument.ticker || instrument.symbol || instrument.id || "").split(/[@:]/)[0].toUpperCase();
  if (!/forex|physical currency/i.test(instrument.type || "") || !/^[A-Z]{3}\/[A-Z]{3}$/.test(pair) ||
      /(?:^|\/)X(?:AU|AG|PD|PT|TI|BR|NG)(?:\/|$)/.test(pair)) return null;
  return pair.endsWith("/JPY") ? 0.01 : 0.0001;
}
