function createInventoryReporter(post) {
  let latest;
  return (account, observedAt, count) => {
    const day = observedAt.slice(0, 10);
    if (latest?.apiKey === account.apiKey && latest.baseURL === account.baseURL && latest.day === day && latest.count === count) return;
    const observation = { apiKey: account.apiKey, baseURL: account.baseURL, day, count };
    latest = observation;
    void post(account, { observed_at: observedAt, count }).then(ok => {
      if (!ok && latest === observation) latest = undefined;
    }).catch(() => { if (latest === observation) latest = undefined; });
  };
}
module.exports = { createInventoryReporter };

