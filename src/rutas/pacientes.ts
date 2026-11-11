import { Router } from "express";

import { autenticar, cargarPerfil, rolDe, soloRol, usuarioPublico } from "../auth";
import type { UsuarioSesion } from "../auth";
import { prisma } from "../prisma";
import { alergenosPorNombre, normalizarPeso } from "../libro";
import { limpiarAlergias, parseId, validarPeso } from "../validaciones";

export const rutasPacientes = Router();

rutasPacientes.use(autenticar, soloRol("medico", "paciente"));

function puedeAcceder(usuario: UsuarioSesion, pacienteId: number): boolean {
  return rolDe(usuario) === "medico" || usuario.id === pacienteId;
}

// GET /api/pacientes/:id
rutasPacientes.get("/:id", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "El id no es válido" });
    return;
  }
  if (!puedeAcceder(res.locals.usuario, id)) {
    res.status(403).json({ error: "No tenés permiso para ver a este paciente" });
    return;
  }

  const paciente = await cargarPerfil(id);
  if (!paciente || !paciente.paciente) {
    res.status(404).json({ error: "No existe el paciente" });
    return;
  }
  res.json(usuarioPublico(paciente));
});

// PATCH /api/pacientes/:id
rutasPacientes.patch("/:id", async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) {
    res.status(400).json({ error: "El id no es válido" });
    return;
  }
  const usuario: UsuarioSesion = res.locals.usuario;
  if (!puedeAcceder(usuario, id)) {
    res.status(403).json({ error: "No tenés permiso para modificar a este paciente" });
    return;
  }

  const { pesoKg, alergias } = req.body ?? {};
  let nuevoPeso: number | undefined;

  if (pesoKg !== undefined) {
    const error = validarPeso(pesoKg);
    if (error) {
      res.status(400).json({ error });
      return;
    }
    const peso = normalizarPeso(pesoKg);
    if (peso === null) {
      res.status(400).json({ error: "El peso es menor al de las tablas del libro" });
      return;
    }
    nuevoPeso = peso;
  }

  let nombresAlergias: string[] | null = null;
  if (alergias !== undefined) {
    if (rolDe(usuario) !== "paciente") {
      res.status(403).json({ error: "Solo el paciente puede cambiar sus alergias" });
      return;
    }
    nombresAlergias = limpiarAlergias(alergias);
    if (nombresAlergias === null) {
      res.status(400).json({ error: "Las alergias no son válidas" });
      return;
    }
  }

  if (nuevoPeso === undefined && nombresAlergias === null) {
    res.status(400).json({ error: "No hay campos para actualizar" });
    return;
  }

  const existe = await prisma.paciente.findUnique({ where: { usuarioId: id } });
  if (!existe) {
    res.status(404).json({ error: "No existe el paciente" });
    return;
  }

  const alergenos = nombresAlergias === null ? null : await alergenosPorNombre(nombresAlergias);
  if (nombresAlergias !== null && alergenos === null) {
    res.status(400).json({ error: "Las alergias tienen que ser de la lista del libro" });
    return;
  }

  await prisma.$transaction(async (tx) => {
    if (alergenos !== null) {
      await tx.pacienteAlergia.deleteMany({ where: { pacienteId: id } });
      await tx.pacienteAlergia.createMany({
        data: alergenos.map((alergeno) => ({ pacienteId: id, alergenoId: alergeno.id })),
      });
    }
    if (nuevoPeso !== undefined) {
      await tx.paciente.update({ where: { usuarioId: id }, data: { pesoKg: nuevoPeso } });
    }
  });

  const paciente = await cargarPerfil(id);
  res.json(usuarioPublico(paciente!));
});
