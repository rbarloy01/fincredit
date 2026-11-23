# Estados Financieros: rendimiento y creación de conceptos

## Cambios

- Se quitó el párrafo específico de Margen financiero ajustado solicitado por el usuario.
- El borrador de conceptos vive en un componente separado: escribir nombre, números o fórmula no vuelve a renderizar la tabla financiera del padre.
- Los ratios y valores de conceptos se reutilizan mientras no cambien sus fuentes. Se usa la caché de cálculo síncrona existente para ratios, conciliaciones y bases verticales, sin conservar resultados entre cambios de datos.
- Se indexan los valores por objeto de estado y cuenta/tipo exactos. Las celdas dejan de recorrer todas las líneas en cada consulta. Se conservan las sumas exactas anteriores, el cero real y la ausencia como null; no se unen nombres parecidos.
- Un número vacío en el editor no agrega un cero accidental.

No cambian las fórmulas de indicadores, límites contractuales ni valores de clientes.

## Flujo de uso comprobado en el código

1. **Importe de una cuenta real:** Estados Financieros → Agregar cuenta y capturar los importes correspondientes. El flujo existente crea la fila inicialmente en cero en los periodos cargados; esos ceros no son una extracción del documento y deben sustituirse por sus valores reales.
2. **Cálculo reutilizable:** Estados Financieros → Conceptos definidos → nombre, cuentas, operadores → Guardar. El concepto se evalúa con las cuentas de cada corte.
3. **Monitoreo contractual:** Indicadores Financieros → Nuevo → Fórmula libre → Agregar una cuenta o métrica → Conceptos definidos. Seleccionar el concepto, completar el cálculo si corresponde y definir límite, unidad y facility. También está disponible como numerador/denominador en Una cuenta entre otra.
4. Si el cálculo sólo sirve a un covenant, se puede armar directamente en el constructor de indicadores, sin crear un concepto aparte. Un concepto guardado por sí solo no crea un covenant ni asigna una facility.

No se requiere un nombre especial ni una conexión manual en código para referenciar un concepto desde un covenant. Las correcciones de Conceptos clave son un flujo diferente: identifican qué cuenta alimenta una métrica estándar existente.

## Archivos

- `src/components/financials/FinancialPanel.tsx`
- `src/components/financials/ConceptEditor.tsx` (nuevo)
- `src/lib/financialStatementValues.ts` (nuevo)
- `tests/financialStatementValues.test.ts` (nuevo)
- Este informe.

## Validación

- Lint: aprobado, cero errores.
- Pruebas: 337 aprobadas, cero fallos.
- Build: aprobado en 14.08 s.
- Diff: sin errores de espacios.
- Prueba local de consulta de 24,000 celdas (24 periodos × 1,000 cuentas): 4,506 ms mediante recorridos repetidos frente a 33 ms con el índice, incluyendo su creación. Los totales fueron idénticos. Esta medición sólo cubre la consulta de valores, no el tiempo total de render del navegador ni garantiza la misma latencia en todos los equipos.
