// Each strategy is a long-only research variant with explicit close-based rules.
export const strategies = {
  channel: {
    name: "Donchian breakout", author: "Richard Donchian",
    description: "A close-confirmed, long-only adaptation of the Turtle System 1 channel lengths.",
    entry: "Enter after a close above the highest high of the preceding 20 bars.",
    exit: "Exit after a close below the lowest low of the preceding 10 bars.",
    source: "https://www.newtraderu.com/wp-content/uploads/2011/11/turtlerules.pdf",
    sourceName: "The Original Turtle Trading Rules", warmup: 20,
  },
  rsi: {
    name: "RSI recovery", author: "J. Welles Wilder",
    description: "A long-only recovery rule using Wilder’s RSI and its conventional 30 and 70 levels.",
    entry: "Enter when Wilder’s 14-bar RSI crosses up through 30.",
    exit: "Exit when RSI crosses down through 70.",
    source: "https://windsorpublishing.com/product/new-concepts-in-technical-trading-systems/",
    sourceName: "Wilder’s New Concepts in Technical Trading Systems", warmup: 15,
  },
};
export const smaCrossover = {
  name: "SMA crossover",
  description: "A long-only trend rule based on two simple moving averages of closing prices.",
  source: "https://doi.org/10.1111/j.1540-6261.1992.tb04681.x",
  sourceName: "Brock, Lakonishok and LeBaron on moving-average rules",
};
export const universes = {
  crypto: ["BTC/USD", "ETH/USD", "SOL/USD"],
  forex: ["EUR/USD", "GBP/USD", "USD/JPY"],
  stocks: ["AAPL", "MSFT", "NVDA"],
};
function example(label, request, strategy, output) {
  const { entry, exit } = strategies[strategy];
  return [label, `${request} ${entry} ${exit} ${output}`];
}

export const examples = {
  screen: [
    example("Crypto at the daily close", "Can you screen Bitcoin, Ethereum and Solana for Donchian breakouts across 250 completed daily candles?", "channel", "Show the signal at the latest completed close and its date."),
    example("FX momentum after a selloff", "Screen EUR/USD, GBP/USD and USD/JPY over 120 completed four-hour candles using RSI recovery.", "rsi", "Report the latest signal and RSI readings."),
    example("Weekly tech watchlist", "Scan Nvidia, Apple and Microsoft for Donchian breakouts across 104 completed weekly candles.", "channel", "Show which markets triggered on the latest completed close."),
    example("US tech bounce watch", "Could you screen Amazon, Alphabet and Meta for RSI recovery over 120 completed daily candles?", "rsi", "Show the latest signal and the dated signal history."),
    example("Yen pairs during the day", "Screen USD/JPY, EUR/JPY and GBP/JPY for Donchian breakouts across 96 completed hourly candles.", "channel", "Report the latest signal and prior channel levels."),
    ["Altcoin trend crossover", "Scan Solana, Dogecoin and XRP/USD for an SMA crossover over 120 completed hourly candles. Enter when the 20-bar SMA crosses above the 50-bar SMA. Exit when the 20-bar SMA crosses below the 50-bar SMA. Show the latest signal and SMA readings."],
  ],
  backtest: [
    example("Apple breakouts after fees", "Can you backtest Donchian breakouts on Apple over 250 completed daily candles with 10 bps in fees per side?", "channel", "Fill at the next available open. Report net return and profit factor."),
    example("Euro bounce after a selloff", "Backtest RSI recovery on EUR/USD over 250 completed four-hour candles with 5 bps in fees per side.", "rsi", "Show the dated signals and next-open fills in the trade log."),
    example("Bitcoin and Ethereum side by side", "Could you backtest Donchian breakouts on Bitcoin and Ethereum over 250 completed daily candles with 8 bps in fees per side?", "channel", "Compare return and maximum drawdown with buy and hold."),
    ["Nvidia’s longer trend", "Backtest Donchian breakouts on Nvidia over 156 completed weekly candles with 5 bps in fees per side. Enter after a close above the highest high of the preceding 55 bars. Exit after a close below the lowest low of the preceding 20 bars. Report net return, maximum drawdown and the trade log."],
    example("S&P 500 rebounds", "Backtest RSI recovery on SPY over 500 completed daily candles with 3 bps in fees per side.", "rsi", "Compare return and maximum drawdown with buy and hold."),
    ["Sterling trend crossover", "Can you backtest an SMA crossover on GBP/USD over 500 completed hourly candles with 2.5 bps in fees per side? Enter when the 10-bar SMA crosses above the 30-bar SMA. Exit when the 10-bar SMA crosses below the 30-bar SMA. Fill at the next available open. Show profit factor and the trade log."],
  ],
};

// These are ordinary editable requests. Their trading dates identify an
// observed signal or completed trade in the archived Twelve Data histories.
export const historicalExamples = {
  screen: [
    example("Bitcoin · September breakout", "Screen BTC/USD for daily Donchian breakouts from 2026-09-01 through 2026-09-21.", "channel", "Report the latest signal and prior channel levels."),
    example("Euro · September RSI recovery", "Screen EUR/USD for daily RSI recovery between 2026-09-01 and 2026-09-18.", "rsi", "Show the latest signal and RSI readings."),
  ],
  backtest: [
    example("Bitcoin · follow a breakout to its exit", "Backtest daily Donchian breakouts on BTC/USD from 2026-09-13 to 2026-10-09 with 10 bps in fees per side.", "channel", "Fill at the next available open. Show profit factor and the trade log."),
    example("Euro · review a completed RSI trade", "Backtest daily RSI recovery on EUR/USD from 2026-03-01 to 2026-09-30 with 3 bps in fees per side.", "rsi", "Show the dated signals and next-open fills in the trade log."),
  ],
};
