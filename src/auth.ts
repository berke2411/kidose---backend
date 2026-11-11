import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import type { Prisma } from "@prisma/client";

import { ESTADO_APROBADA } from "./estados";
import { prisma } from "./prisma";

const secreto = process.env.JWT_SECRET;
if (!secreto) {
  throw new Error("Falta JWT_SECRET en el archivo .env");
}

export type Rol = "admin" | "medico" | "paciente";

export const incluirSesion = {
  administrador: true,
  paciente: true,
  medico: { include: { estado: true } },
} satisfies Prisma.UsuarioInclude;

export const incluirPerfil = {
  administrador: true,
  paciente: { include: { alergias: { include: { alergeno: true }, orderBy: { alergenoId: "asc" } } } },
  medico: { include: { estado: true, hospital: true, matricula: { include: { especialidad: true } } } },
} satisfies Prisma.UsuarioInclude;

export type UsuarioSesion = Prisma.UsuarioGetPayload<{ include: typeof incluirSesion }>;
export type UsuarioPerfil = Prisma.UsuarioGetPayload<{ include: typeof incluirPerfil }>;

export function rolDe(usuario: UsuarioSesion): Rol | null {
  if (usuario.medico) return "medico";
  if (usuario.paciente) return "paciente";
  if (usuario.administrador) return "admin";
  return null;
}

export function cargarPerfil(id: number) {
  return prisma.usuario.findUnique({ where: { id }, include: incluirPerfil });
}

export function crearToken(usuario: UsuarioSesion): string {
  return jwt.sign({ id: usuario.id, rol: rolDe(usuario) }, secreto as string, { expiresIn: "7d" });
}

export function usuarioPublico(usuario: UsuarioPerfil) {
  const { id, nombre, email, dni } = usuario;

  if (usuario.medico) {
    const { estado, matricula, hospital } = usuario.medico;
    return {
      id,
      rol: "medico",
      estado: estado.nombre,
      nombre,
      email,
      dni,
      matricula: matricula.numero,
      especialidad: matricula.especialidad.nombre,
      hospital: hospital.nombre,
    };
  }

  if (usuario.paciente) {
    const { fechaNacimiento, direccion, latitud, longitud, pesoKg, alergias } = usuario.paciente;
    return {
      id,
      rol: "paciente",
      estado: ESTADO_APROBADA,
      nombre,
      email,
      dni,
      fechaNacimiento,
      direccion,
      latitud,
      longitud,
      pesoKg,
      alergias: alergias.map((alergia) => alergia.alergeno.nombre),
    };
  }

  return { id, rol: "admin", estado: ESTADO_APROBADA, nombre, email, dni };
}

export async function autenticar(req: Request, res: Response, next: NextFunction): Promise<void> {
  const cabecera = req.headers.authorization ?? "";
  if (!cabecera.startsWith("Bearer ")) {
    res.status(401).json({ error: "Falta iniciar sesión" });
    return;
  }

  let id: number;
  try {
    const datos = jwt.verify(cabecera.slice("Bearer ".length), secreto as string);
    id = typeof datos === "object" ? Number(datos.id) : 0;
  } catch {
    res.status(401).json({ error: "La sesión no es válida o venció" });
    return;
  }

  const usuario = await prisma.usuario.findUnique({ where: { id }, include: incluirSesion });
  const habilitada =
    usuario !== null &&
    rolDe(usuario) !== null &&
    (usuario.medico === null || usuario.medico.estado.nombre === ESTADO_APROBADA);
  if (!usuario || !habilitada) {
    res.status(401).json({ error: "La cuenta no está habilitada" });
    return;
  }

  res.locals.usuario = usuario;
  next();
}

export function soloRol(...roles: Rol[]) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    const rol = rolDe(res.locals.usuario as UsuarioSesion);
    if (rol === null || !roles.includes(rol)) {
      res.status(403).json({ error: "No tenés permiso para hacer esto" });
      return;
    }
    next();
  };
}
