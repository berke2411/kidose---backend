import { Router } from "express";

import { autenticar, cargarPerfil, incluirPerfil, soloRol, usuarioPublico } from "../auth";
import { ESTADO_APROBADA, ESTADO_BAJA, ESTADO_PENDIENTE, ESTADO_RECHAZADA, ESTADOS } from "../estados";
import { prisma } from "../prisma";
import { parseId, texto } from "../validaciones";

export const rutasUsuarios = Router();

rutasUsuarios.use(autenticar, soloRol("admin"));

const TRANSICIONES: Record<string, string[]> = {
  [ESTADO_PENDIENTE]: [ESTADO_APROBADA, ESTADO_RECHAZADA],
  [ESTADO_APROBADA]: [ESTADO_BAJA],
  [ESTADO_BAJA]: [ESTADO_APROBADA],
  [ESTADO_RECHAZADA]: [],
};

// GET /api/usuarios?estado=pendiente
rutasUsuarios.get("/", async (req, res) => {
  const estado = texto(req.query.estado);
  if (estado !== "" && !ESTADOS.includes(estado)) {
    res.status(400).json({ error: "El estado no es válido" });
    return;
  }

  const medicos = await prisma.usuario.findMany({
    where: { medico: estado !== "" ? { is: { estado: { nombre: estado } } } : { isNot: null } },
    orderBy: { createdAt: "desc" },
    include: incluirPerfil,
  });
  res.json(medicos.map((medico) => usuarioPublico(medico)));
});

// PATCH /api/usuarios/:id
rutasUsuarios.patch("/:id", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "El id no es válido" });
    return;
  }

  const estado = texto(req.body?.estado);
  if (estado !== ESTADO_APROBADA && estado !== ESTADO_RECHAZADA && estado !== ESTADO_BAJA) {
    res.status(400).json({ error: "El estado debe ser aprobada, rechazada o baja" });
    return;
  }

  const usuario = await cargarPerfil(id);
  if (!usuario || !usuario.medico) {
    res.status(404).json({ error: "No existe la solicitud" });
    return;
  }

  const estadoActual = usuario.medico.estado.nombre;
  if (!(TRANSICIONES[estadoActual] ?? []).includes(estado)) {
    res.status(409).json({ error: `No se puede pasar una cuenta de ${estadoActual} a ${estado}` });
    return;
  }

  await prisma.medico.update({ where: { usuarioId: id }, data: { estado: { connect: { nombre: estado } } } });
  const actualizado = await cargarPerfil(id);
  res.json(usuarioPublico(actualizado!));
});
