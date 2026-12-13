import { exchangeDay } from "./instruments.mjs";

// Equity uses 1 unit of starting capital. Treat round-off noise as breakeven.
export function realizedPnl(exitEquity, entryEquity) {
  const difference = exitEquity - entryEquity;
  const roundoff = Math.max(Math.abs(exitEquity), Math.abs(entryEquity)) * Number.EPSILON * 8;
  return Math.abs(difference) <= roundoff ? 0 : difference;
}

export function backtestMetrics(trades, interval, exchangeZone) {
  let wins = 0, losses = 0, profit = 0, loss = 0;
  const exitDays = new Map();
  const tradeExitDayZone = interval < 1440 ? exchangeZone : interval === 1440 ? "UTC" : null;
  for (const trade of trades) {
    const pnl = trade.realizedPnlPct;
    if (pnl > 0) {
      wins++;
      profit += pnl;
    } else if (pnl < 0) {
      losses++;
      loss += pnl;
    }
    if (tradeExitDayZone) {
      const day = exchangeDay(trade.exitTime, tradeExitDayZone);
      const totals = exitDays.get(day) || [0, 0];
      if (pnl > 0) totals[0] += pnl;
      else totals[1] -= pnl;
      exitDays.set(day, totals);
    }
  }
  const closedTrades = trades.length;
  const winningTradeExitDays = [...exitDays.values()].filter(([gain, cost]) => realizedPnl(gain, cost) > 0).length;
  const unavailable = {};
  const noTrades = "No closed trades.";
  const orReason = (key, condition, value, reason) => {
    if (condition) return value;
    unavailable[key] = reason;
    return null;
  };
  return {
    closedTrades, wins, losses, breakevens: closedTrades - wins - losses,
    winRatePct: orReason("winRatePct", closedTrades, 100 * wins / closedTrades, noTrades),
    profitFactor: orReason("profitFactor", losses, profit / -loss, closedTrades ? "No losing trades." : noTrades),
    avgWinPct: orReason("avgWinPct", wins, profit / wins, closedTrades ? "No winning trades." : noTrades),
    avgLossPct: orReason("avgLossPct", losses, loss / losses, closedTrades ? "No losing trades." : noTrades),
    expectancyPct: orReason("expectancyPct", closedTrades, (profit + loss) / closedTrades, noTrades),
    realizedPnlPct: profit + loss,
    tradeExitDays: tradeExitDayZone ? exitDays.size : null,
    winningTradeExitDays: tradeExitDayZone ? winningTradeExitDays : null,
    tradeExitDayWinRatePct: orReason(
      "tradeExitDayWinRatePct", exitDays.size, 100 * winningTradeExitDays / exitDays.size,
      tradeExitDayZone ? noTrades : "Use daily or intraday candles to identify trade exit days.",
    ),
    tradeExitDayZone,
    unavailable,
  };
}
