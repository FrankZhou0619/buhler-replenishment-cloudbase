const pilotAliases = { M4: 43, M5: 44 };
const validRackId = id => Number.isInteger(id) && id >= 1 && id <= 999;

export function createRackAccess(config) {
  const configuredAliases = { M4: Number(config.APP_RACK_M4 || '43'), M5: Number(config.APP_RACK_M5 || '44') };
  const aliasesValid = configuredAliases.M4 !== configuredAliases.M5 && Object.values(configuredAliases).every(validRackId);
  const aliasesFor = board => board.pilot ? pilotAliases : aliasesValid ? configuredAliases : {};
  let lines = [];
  let invalidLineConfig = false;
  if (config.APP_LINE_RACKS) {
    try {
      const value = JSON.parse(config.APP_LINE_RACKS);
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      const entries = Object.entries(value);
      if (entries.length > 40 || entries.some(([name, racks]) => !/^[\p{L}\p{N}_-]{1,40}$/u.test(name) ||
        !Array.isArray(racks) || !racks.length || racks.length > 40 || !racks.every(validRackId))) throw new Error();
      lines = entries;
    } catch {
      invalidLineConfig = true;
    }
  }

  function scopeOptions(board) {
    const aliases = aliasesFor(board);
    return [
      ...lines.map(([name, racks]) => ({ key: `line:${name}`, label: `${name} · ${racks.join('、')} 号货架`, kind: 'line' })),
      ...Object.keys(pilotAliases).map(key => ({ key, label: aliases[key] ? `${key} · ${aliases[key]} 号货架` : key, kind: 'rack', rackId: aliases[key] })),
      ...board.layout.map(({ rack, label }) => ({ key: `rack:${rack}`, rackId: rack, label: label ? `${label} · ${rack} 号货架` : `${rack} 号货架`, kind: 'rack' }))
    ];
  }

  function allowedRacks(board, scopes) {
    const aliases = aliasesFor(board);
    const byLine = new Map(lines.map(([name, racks]) => [`line:${name}`, racks]));
    const result = new Set();
    for (const scope of scopes) {
      if (Object.hasOwn(aliases, scope)) result.add(aliases[scope]);
      else if (/^rack:[1-9]\d{0,2}$/.test(scope)) result.add(Number(scope.slice(5)));
      else for (const rack of byLine.get(scope) ?? []) result.add(rack);
    }
    return result;
  }

  return { scopeOptions, allowedRacks, invalidLineConfig };
}
