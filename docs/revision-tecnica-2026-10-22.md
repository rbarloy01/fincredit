# Revisión técnica de FinMonitor — 22 de octubre de 2026

Alcance: inspección del código actual y de las pantallas de loan tapes accesibles en producción. No es una auditoría exhaustiva de seguridad ni una certificación de todos los cálculos. Los cambios se validaron primero localmente y posteriormente se publicaron en producción a petición del usuario. No se modificaron usuarios ni datos de producción.

## Correcciones realizadas

1. **Alta — aislamiento entre organizaciones al eliminar usuarios.** `api/admin/users/delete.ts` verificaba el rol manager, pero usaba una clave administrativa para eliminar cualquier identificador recibido sin comprobar la organización del destinatario. Ahora exige organización, identificador válido y pertenencia comprobada; bloquea la autoeliminación y no elimina si la consulta falla. Verificado mediante respuestas simuladas, nunca contra cuentas reales.
2. **Alta — respuestas tardías y errores al abrir un cliente.** `ClientDetail.tsx` podía conservar la entidad anterior si la nueva carga no devolvía un cliente o fallaba, y una respuesta anterior podía sobrescribir la nueva. Ahora invalida peticiones anteriores, limpia el cliente al cargar, comprueba su identidad antes de renderizar y muestra un error con reintento. También reinicia el filtro de facility al cambiar de cliente.
3. **Alta — mora desconocida presentada como cero en el cockpit.** Sus tarjetas, comparación narrativa y detalle del corte ahora exigen la cobertura de DPD ya establecida para los indicadores (80% del saldo). Sin cobertura, sin saldo o con un resumen agregado presentan N/D. Una cartera con DPD reportado en cero conserva 0%. Las comparaciones no calculan mejora/deterioro contra un corte sin cobertura suficiente. No se cambiaron las fronteras de clasificación de `portfolioRules.ts`.
4. **Media — variación porcentual con base cero y etiqueta de atraso.** La narrativa ya no presenta +0% cuando el saldo inicial es cero: muestra variación N/D. El rango de atraso de la narrativa usa las reglas centrales en lugar de decir 1–90 días cuando el cálculo corresponde a 31–90.

## Pendientes prioritarios

- **Alta — agrupación económica inferida demasiado agresiva.** En Pro Mujer se observó un grupo de 2,798 acreditados, con 46.79% del saldo y confianza alta. `economicGroups.ts` une por apellidos y aplica cierre transitivo; compartir apellidos no demuestra vinculación económica. Separar grupos confirmados de sugerencias, exigir evidencia o aprobación para consolidarlos y permitir revisar/deshacer las uniones. No se alteró esa regla automáticamente.
- **Alta — extender N/D a todas las representaciones de mora.** Las correcciones cubren tarjetas, narrativa y detalle del cockpit. Aún se necesita revisar las gráficas, el workspace (`loanTapeWorkspace.ts` trata DPD ausente como cero en sus tendencias) y las exportaciones para que compartan la misma disponibilidad de datos. Crear un contrato de métrica con valor, disponibilidad y fuente evitaría criterios divergentes entre pantallas.
- **Alta — alta de usuarios incompleta.** `api/admin/users/create.ts` no comprueba la respuesta al insertar el perfil después de crear la cuenta Auth. Si falla ese paso puede informar éxito y dejar una cuenta sin perfil. Hace falta gestionar explícitamente ese estado y su recuperación antes de anunciar éxito.
- **Media — listas grandes y navegador estrecho.** La pantalla de grupos económicos renderiza miles de controles individuales; paginar o virtualizar la lista reduciría el costo. El menú lateral fijo deja poco espacio al reporte en el navegador integrado estrecho: adaptar navegación y controles a ese ancho.
- **Media — pruebas de interfaz y observabilidad.** Añadir recorridos automatizados para cambio rápido de cliente, fallo/reintento de carga, indicadores por facility y ausencia de cortes. Registrar tiempos y fallos por operación sin datos personales permitiría detectar regresiones antes de que el usuario las reporte.

## Pruebas añadidas

- `tests/adminUserDeletion.test.ts`: pertenencia permitida, organización ajena, perfil inexistente, error del proveedor, manager sin organización, autoeliminación e identificador inválido.
- `tests/loanTapeCockpitQuality.test.ts`: DPD cero válido, cobertura ausente/parcial/límite, resumen, saldo cero, narrativa sin falso cumplimiento y variación sin base.

La carga de cliente se revisó en código; queda pendiente reproducir sus carreras con una prueba automatizada de interfaz. La suite local no equivale a validar estos cambios publicados en producción.

## Validación final

- `npm run lint`: aprobado, cero errores.
- `npm test`: 281 pruebas aprobadas, cero fallos.
- `npm run build`: aprobado (35.25 segundos en la ejecución final).
- `git diff --check`: aprobado.

## Archivos modificados en esta revisión

- `api/admin/users/delete.ts`
- `src/components/clients/ClientDetail.tsx` (conserva cambios previos de la rama)
- `src/components/loantape/LoanTapeCockpit.tsx`
- `src/lib/loanTapeCockpit.ts`
- `tests/adminUserDeletion.test.ts` (nuevo)
- `tests/loanTapeCockpitQuality.test.ts` (nuevo)
- `docs/revision-tecnica-2026-10-22.md` (nuevo)


## Publicación posterior

- Producción: https://finmonitor-base.vercel.app/
- Despliegue: `dpl_HwPtuHeLNgw6BYrufYLYJ3fYXA3b`, estado READY, destino production.
- Vercel confirmó que el dominio de producción apunta al despliegue nuevo.
- Verificación HTTP: inicio 200; GET del endpoint administrativo de eliminación 405 (método rechazado, sin modificar datos).
- Estas comprobaciones confirman la publicación y disponibilidad básica; no sustituyen una prueba funcional autenticada de todos los recorridos.
