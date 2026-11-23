-- Covenants de fuente externa (calificadora, Buró, SAT, auditor). La regla y las lecturas viven en
-- covenants.formula_by_period['__finmonitor_external_v1__']; la app los reconoce por esa llave aunque el
-- tipo guardado sea 'hacer'. Esta migración solo permite guardar el tipo real 'externo'. Opcional.
ALTER TABLE covenants DROP CONSTRAINT IF EXISTS covenants_type_check;
ALTER TABLE covenants ADD CONSTRAINT covenants_type_check CHECK (type IN ('financial', 'hacer', 'noHacer', 'externo'));
