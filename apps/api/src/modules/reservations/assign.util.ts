// Atribuição de mesas (função pura — testada em assign.util.spec.ts).
// DECISÃO DE DESIGN (spec §4.2): menos mesas SEMPRE primeiro — única antes de par,
// par antes de trio — juntar mesas tem custo operacional; o desperdício ocasional
// é comportamento esperado. Junta no máximo 3 mesas (ex. 12 pessoas = 4+4+4); o
// teto de pessoas é a definição "Grupo máximo online" (reservationMaxPartySize).
export interface AssignableTable {
  id: string;
  seats: number;
  area: string | null;
  joinable: boolean;
  bookableOnline: boolean;
  sortOrder: number;
}

export function assignTables(
  tables: AssignableTable[],
  occupied: Set<string>,
  partySize: number,
  channel: 'ONLINE' | 'MANUAL',
): string[] | null {
  const free = tables.filter(
    (t) => !occupied.has(t.id) && (channel === 'MANUAL' || t.bookableOnline),
  );

  const single = free
    .filter((t) => t.seats >= partySize)
    .sort((a, b) => a.seats - b.seats || a.sortOrder - b.sortOrder)[0];
  if (single) return [single.id];

  // Mesas sem área ("sem-área") formam o seu próprio grupo juntável: a guarda
  // `a.area !== b.area` abaixo impede na mesma juntar uma sem-área com uma que
  // tenha área. Antes filtrava-se `t.area !== null`, o que deixava as lojas que
  // não configuram áreas sem poder juntar mesas — grupos > maior mesa única
  // ficavam sempre indisponíveis.
  const joinables = free.filter((t) => t.joinable);

  // Par (2 mesas), preferido a um trio. Best-fit: menor desperdício, depois menor soma.
  let bestPair: { ids: string[]; waste: number; sum: number } | null = null;
  for (let i = 0; i < joinables.length; i++) {
    for (let j = i + 1; j < joinables.length; j++) {
      const a = joinables[i];
      const b = joinables[j];
      if (a.area !== b.area) continue;
      const sum = a.seats + b.seats;
      if (sum < partySize) continue;
      const waste = sum - partySize;
      if (!bestPair || waste < bestPair.waste || (waste === bestPair.waste && sum < bestPair.sum)) {
        bestPair = { ids: [a.id, b.id], waste, sum };
      }
    }
  }
  if (bestPair) return bestPair.ids;

  // Trio (3 mesas) — só quando nem única nem par servem (ex. 12 pessoas com mesas de 4).
  // As três têm de ser da mesma área; mesmo best-fit. Máximo de mesas juntas = 3.
  let bestTrio: { ids: string[]; waste: number; sum: number } | null = null;
  for (let i = 0; i < joinables.length; i++) {
    for (let j = i + 1; j < joinables.length; j++) {
      if (joinables[i].area !== joinables[j].area) continue;
      for (let k = j + 1; k < joinables.length; k++) {
        const a = joinables[i];
        const b = joinables[j];
        const c = joinables[k];
        if (b.area !== c.area) continue; // a.area === b.area já garantido acima
        const sum = a.seats + b.seats + c.seats;
        if (sum < partySize) continue;
        const waste = sum - partySize;
        if (!bestTrio || waste < bestTrio.waste || (waste === bestTrio.waste && sum < bestTrio.sum)) {
          bestTrio = { ids: [a.id, b.id, c.id], waste, sum };
        }
      }
    }
  }
  return bestTrio ? bestTrio.ids : null;
}
