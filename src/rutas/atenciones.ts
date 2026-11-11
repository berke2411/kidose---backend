import type { Prisma } from "@prisma/client";
import { Router } from "express";

import { autenticar, rolDe, soloRol } from "../auth";
import type { UsuarioSesion } from "../auth";
import { prisma } from "../prisma";
import { incluirFila, incluirMedicamento, medicamentoPublico, normalizarPeso, resumenDeLaFila } from "../libro";
import { parseFecha, parseId, validarPeso } from "../validaciones";

export const rutasAtenciones = Router();

rutasAtenciones.use(autenticar);

const incluirAtencion = {
  hospital: true,
  medico: { include: { usuario: true } },
  dosis: {
    orderBy: { hora: "asc" },
    include: { unidad: true, medicamento: { include: incluirMedicamento } },
  },
} satisfies Prisma.AtencionInclude;

type AtencionCompleta = Prisma.AtencionGetPayload<{ include: typeof incluirAtencion }>;

async function atencionesPublicas(atenciones: AtencionCompleta[]) {
  const medicamentoIds = atenciones.flatMap((atencion) => atencion.dosis.map((dosis) => dosis.medicamentoId));
  const pesos = atenciones.map((atencion) => atencion.pesoKg);
  const filas = await prisma.filaLibro.findMany({
    where: { medicamentoId: { in: medicamentoIds }, peso: { in: pesos } },
    include: incluirFila,
  });

  return atenciones.map((atencion) => ({
    id: atencion.id,
    pacienteId: atencion.pacienteId,
    medicoId: atencion.medicoId,
    lugar: atencion.hospital.nombre,
    pesoKg: atencion.pesoKg,
    fecha: atencion.fecha,
    medico: { id: atencion.medicoId, nombre: atencion.medico.usuario.nombre },
    dosis: atencion.dosis.map((dosis) => {
      const fila = filas.find((otra) => otra.medicamentoId === dosis.medicamentoId && otra.peso === atencion.pesoKg);
      return {
        id: dosis.id,
        atencionId: dosis.atencionId,
        medicamentoId: dosis.medicamentoId,
        nombre: dosis.medicamento.nombre,
        via: dosis.medicamento.via.nombre,
        cantidad: dosis.cantidad,
        unidad: dosis.unidad.nombre,
        detalle: fila ? resumenDeLaFila(fila) : "",
        hora: dosis.hora,
        medicamento: medicamentoPublico(dosis.medicamento),
      };
    }),
  }));
}

// GET /api/atenciones?pacienteId=1
rutasAtenciones.get("/", soloRol("medico", "paciente"), async (req, res) => {
  const usuario: UsuarioSesion = res.locals.usuario;
  let pacienteId: number | null;

  if (rolDe(usuario) === "paciente") {
    pacienteId = req.query.pacienteId === undefined ? usuario.id : parseId(req.query.pacienteId);
    if (pacienteId !== usuario.id) {
      res.status(403).json({ error: "No tenés permiso para ver este historial" });
      return;
    }
  } else {
    pacienteId = parseId(req.query.pacienteId);
    if (!pacienteId) {
      res.status(400).json({ error: "Falta el paciente" });
      return;
    }
  }

  const atenciones = await prisma.atencion.findMany({
    where: { pacienteId },
    orderBy: { fecha: "desc" },
    include: incluirAtencion,
  });
  res.json(await atencionesPublicas(atenciones));
});

// POST /api/atenciones
rutasAtenciones.post("/", soloRol("medico"), async (req, res) => {
  const usuario: UsuarioSesion = res.locals.usuario;
  const medico = usuario.medico!;
  const cuerpo = req.body ?? {};

  const pacienteId = parseId(cuerpo.pacienteId);
  if (!pacienteId) {
    res.status(400).json({ error: "Falta el paciente" });
    return;
  }

  const errorPeso = validarPeso(cuerpo.pesoKg);
  if (errorPeso) {
    res.status(400).json({ error: errorPeso });
    return;
  }
  const pesoKg = normalizarPeso(cuerpo.pesoKg);
  if (pesoKg === null) {
    res.status(400).json({ error: "El peso es menor al de las tablas del libro" });
    return;
  }

  if (!Array.isArray(cuerpo.dosis) || cuerpo.dosis.length === 0) {
    res.status(400).json({ error: "Falta suministrar al menos una dosis" });
    return;
  }
  if (cuerpo.dosis.length > 50) {
    res.status(400).json({ error: "Hay demasiadas dosis en una sola atención" });
    return;
  }

  const paciente = await prisma.paciente.findUnique({ where: { usuarioId: pacienteId } });
  if (!paciente) {
    res.status(404).json({ error: "No existe el paciente" });
    return;
  }

  const ids: number[] = [];
  for (const item of cuerpo.dosis) {
    const medicamentoId = parseId(item?.medicamentoId);
    if (!medicamentoId) {
      res.status(400).json({ error: "Hay una dosis sin medicamento válido" });
      return;
    }
    ids.push(medicamentoId);
  }
  const medicamentos = await prisma.medicamento.findMany({
    where: { id: { in: ids } },
    include: { filas: { where: { peso: pesoKg }, include: incluirFila } },
  });

  const dosisParaCrear: Prisma.DosisUncheckedCreateWithoutAtencionInput[] = [];
  for (const item of cuerpo.dosis) {
    const medicamento = medicamentos.find((otro) => otro.id === Number(item.medicamentoId));
    if (!medicamento) {
      res.status(404).json({ error: "No existe uno de los medicamentos" });
      return;
    }

    const cantidad = item.cantidad;
    if (typeof cantidad !== "number" || !(cantidad > 0)) {
      res.status(400).json({ error: `La cantidad de ${medicamento.nombre} no es válida` });
      return;
    }

    const fila = medicamento.filas[0];
    if (!fila) {
      res.status(400).json({ error: `El libro no tiene ${medicamento.nombre} en la tabla de ${pesoKg} kg` });
      return;
    }
    if (cantidad < fila.cantidadMin * 0.999 || cantidad > fila.cantidadMax * 1.001) {
      res.status(400).json({ error: `La dosis de ${medicamento.nombre} no coincide con la del libro para ${pesoKg} kg` });
      return;
    }

    const hora = item.hora === undefined ? new Date() : parseFecha(item.hora);
    if (!hora) {
      res.status(400).json({ error: "La hora de una dosis no es válida" });
      return;
    }

    dosisParaCrear.push({
      medicamentoId: medicamento.id,
      cantidad,
      unidadId: fila.unidadId,
      hora,
    });
  }

  const atencion = await prisma.$transaction(async (tx) => {
    await tx.paciente.update({ where: { usuarioId: pacienteId }, data: { pesoKg } });
    return tx.atencion.create({
      data: {
        pacienteId,
        medicoId: medico.usuarioId,
        hospitalId: medico.hospitalId,
        pesoKg,
        dosis: { create: dosisParaCrear },
      },
      include: incluirAtencion,
    });
  });

  const [publica] = await atencionesPublicas([atencion]);
  res.status(201).json(publica);
});
