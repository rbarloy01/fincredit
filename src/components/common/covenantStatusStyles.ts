// Paleta compartida: el color representa el estado evaluado, no el signo de una cifra.
export function covenantStatusClass(status: string | undefined, variant: 'badge' | 'period' = 'badge'): string {
  if (variant === 'period') {
    if (status === 'cumple') return 'bg-emerald-600 text-white border-emerald-700';
    if (status === 'incumple') return 'bg-rose-600 text-white border-rose-700';
    if (status === 'alerta') return 'bg-amber-400 text-amber-950 border-amber-500';
    return 'bg-slate-50 text-slate-400 border-slate-200';
  }
  if (status === 'cumple') return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  if (status === 'incumple') return 'bg-rose-100 text-rose-800 border-rose-200';
  if (status === 'alerta') return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-slate-100 text-slate-500 border-slate-200';
}
export function covenantStatusTextClass(status: string | undefined): string {
  return status === 'cumple' ? 'text-emerald-800' : status === 'incumple' ? 'text-rose-800' : status === 'alerta' ? 'text-amber-800' : 'text-slate-500';
}
export function covenantStatusBarClass(status: string | undefined): string {
  return status === 'cumple' ? 'bg-emerald-600' : status === 'incumple' ? 'bg-rose-600' : status === 'alerta' ? 'bg-amber-400' : 'bg-slate-400';
}
