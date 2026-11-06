-- Una factura emitida no se modifica ni se borra (Verifactu: inalterabilidad de los registros). Se corrige con una rectificativa.
-- Solo las pruebas automáticas, y únicamente dentro de su transacción, pueden saltarse la regla con servig.purge = 'on'.
CREATE OR REPLACE FUNCTION servig_protect_invoice() RETURNS trigger AS $$
BEGIN
  IF current_setting('servig.purge', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_TABLE_NAME = 'Invoice' THEN
    IF OLD."status" = 'EMITIDA' THEN
      RAISE EXCEPTION 'Una factura emitida no se puede modificar ni borrar' USING ERRCODE = 'P0001';
    END IF;
  ELSIF TG_OP = 'DELETE' OR TG_OP = 'UPDATE' THEN
    IF EXISTS (SELECT 1 FROM "Invoice" i WHERE i."id" = OLD."invoiceId" AND i."status" = 'EMITIDA') THEN
      RAISE EXCEPTION 'Las líneas de una factura emitida no se pueden modificar ni borrar' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER invoice_immutable BEFORE UPDATE OR DELETE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION servig_protect_invoice();
CREATE TRIGGER invoice_line_immutable BEFORE UPDATE OR DELETE ON "InvoiceLine" FOR EACH ROW EXECUTE FUNCTION servig_protect_invoice();
