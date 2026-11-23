# Paleta compartida entre Aforo y covenants

Se unifica la presentación de estados con la paleta que ya utilizaba Indicadores Financieros: verde es cumplimiento, rojo es incumplimiento, ámbar se reserva para alerta y gris para sin datos, sin monitoreo o no aplicación. No se crean alertas ni umbrales nuevos.

La tarjeta de resumen de Aforo adopta fondo blanco y borde gris, como las tarjetas de covenants. La holgura toma el color del estado evaluado (también respeta pausas y operadores estrictos); la barra de un aforo incumplido pasa de amarillo a rojo. Las etiquetas del histórico usan el mismo estilo que el reporte por periodo de los covenants.

El módulo compartido evita que ambas secciones mantengan paletas distintas. Los estilos previos de los covenants se conservan. No se modifican cálculos, límites, datos guardados ni resultados de evaluación.

## Archivos

- src/components/common/covenantStatusStyles.ts
- src/components/covenants/FinancialCovenantsPanel.tsx
- src/components/aforo/AforoPanel.tsx
- Este informe.

## Interfaz

Prueba local con datos ficticios: aforo 1.25x contra mínimo 1.40x presenta holgura -0.15x, tarjeta y aviso rojos y barra roja; al pasar la vigencia a máximo 1.40x presenta holgura 0.15x, tarjeta y aviso verdes. El resumen conserva fondo blanco. No se cambiaron registros de clientes reales.

Evidencia: /Users/syscap/Documents/FinMonitor Analisis/2026-10-30/aforo-colores-covenants.png.

## Validación final

- npm run lint: cero errores.
- npm test: 390 pruebas aprobadas, cero fallos.
- npm run build: aprobado (1 min 59 s).
- diff sin errores de espacios.
- La comprobación de colores se realizó con el panel real y almacenamiento simulado; no se alteraron datos de producción.
