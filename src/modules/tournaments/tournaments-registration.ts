import { prisma } from '../../shared/db';
import { publishTournamentUpdated } from './hub';
import type { TournamentsModel } from './model';
import {
  mapDetail,
  simplePlayerSelect,
  tournamentDetailInclude,
  UUID_RE,
} from './tournaments-mapper';

export async function listMyTournamentInvites(
  playerId: string
): Promise<TournamentsModel.myInviteItem[]> {
  const rows = await prisma.tournamentInvite.findMany({
    where: {
      playerId,
      status: { in: ['pending', 'accepted', 'declined'] },
      tournament: { status: { not: 'draft' } },
    },
    orderBy: [{ createdAt: 'desc' }],
    include: {
      invitedBy: { select: simplePlayerSelect },
      tournament: {
        include: {
          _count: { select: { participants: true } },
        },
      },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    message: row.message,
    createdAt: row.createdAt.toISOString(),
    invitedBy: row.invitedBy,
    tournament: {
      id: row.tournament.id,
      slug: row.tournament.slug,
      title: row.tournament.title,
      status: row.tournament.status,
      visibility: row.tournament.visibility,
      startsAt: row.tournament.startsAt.toISOString(),
      maxParticipants: row.tournament.maxParticipants,
      participantsCount: row.tournament._count.participants,
    },
  }));
}

export async function registerPlayerForOpenTournament(
  tournamentId: string,
  playerId: string,
  isStaff: boolean
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 403 | 404; message: string }
> {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    include: { _count: { select: { participants: true } } },
  });
  if (!tournament) {
    return { ok: false, status: 404, message: 'Турнир не найден' };
  }
  if (tournament.visibility !== 'open') {
    return {
      ok: false,
      status: 403,
      message: 'Это закрытый турнир: вход только по приглашению или коду',
    };
  }
  if (tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Регистрация на этот турнир сейчас закрыта' };
  }

  const now = new Date();
  if (tournament.registrationStartsAt && now < tournament.registrationStartsAt) {
    return { ok: false, status: 400, message: 'Регистрация ещё не открылась' };
  }
  if (tournament.registrationEndsAt && now > tournament.registrationEndsAt) {
    return { ok: false, status: 400, message: 'Срок регистрации уже истёк' };
  }

  const already = await prisma.tournamentParticipant.findUnique({
    where: { tournamentId_playerId: { tournamentId, playerId } },
  });
  if (already) {
    return { ok: false, status: 400, message: 'Вы уже записаны на этот турнир' };
  }
  if (tournament._count.participants >= tournament.maxParticipants) {
    return { ok: false, status: 400, message: 'Все слоты турнира уже заняты' };
  }

  const player = await prisma.player.findUnique({
    where: { id: playerId },
    select: { pts: true },
  });
  if (!player) {
    return { ok: false, status: 404, message: 'Игрок не найден' };
  }
  if (tournament.minPts !== null && player.pts < tournament.minPts) {
    return {
      ok: false,
      status: 403,
      message: `Требуется рейтинг не ниже ${tournament.minPts} ПТС`,
    };
  }
  if (tournament.maxPts !== null && player.pts > tournament.maxPts) {
    return {
      ok: false,
      status: 403,
      message: `Допуск для игроков с рейтингом не выше ${tournament.maxPts} ПТС`,
    };
  }

  await prisma.tournamentParticipant.create({
    data: { tournamentId, playerId },
  });

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournamentId);
  return { ok: true, tournament: mapDetail(updated, { playerId, isStaff }) };
}

export async function withdrawPlayerRegistration(
  tournamentId: string,
  playerId: string,
  isStaff: boolean
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 404; message: string }
> {
  const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
  if (!tournament) {
    return { ok: false, status: 404, message: 'Турнир не найден' };
  }
  if (tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Отменить участие можно только до старта сетки' };
  }
  const existing = await prisma.tournamentParticipant.findUnique({
    where: { tournamentId_playerId: { tournamentId, playerId } },
  });
  if (!existing) {
    return { ok: false, status: 400, message: 'Вы не числитесь в участниках турнира' };
  }

  await prisma.tournamentParticipant.delete({
    where: { id: existing.id },
  });

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournamentId);
  return { ok: true, tournament: mapDetail(updated, { playerId, isStaff }) };
}

export async function joinTournamentByInviteCode(
  rawCode: string,
  playerId: string,
  isStaff: boolean
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 404; message: string }
> {
  const code = rawCode.trim().toUpperCase();
  const tournament = await prisma.tournament.findUnique({
    where: { inviteCode: code },
    include: { _count: { select: { participants: true } } },
  });
  if (!tournament || tournament.visibility !== 'closed') {
    return { ok: false, status: 404, message: 'Турнир с таким кодом приглашения не найден' };
  }
  if (tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Набор участников в этот турнир уже закрыт' };
  }

  const already = await prisma.tournamentParticipant.findUnique({
    where: { tournamentId_playerId: { tournamentId: tournament.id, playerId } },
  });
  if (already) {
    const loaded = await prisma.tournament.findUniqueOrThrow({
      where: { id: tournament.id },
      include: tournamentDetailInclude,
    });
    return { ok: true, tournament: mapDetail(loaded, { playerId, isStaff }) };
  }

  if (tournament._count.participants >= tournament.maxParticipants) {
    return { ok: false, status: 400, message: 'Все слоты турнира уже заняты' };
  }

  await prisma.$transaction([
    prisma.tournamentParticipant.create({
      data: { tournamentId: tournament.id, playerId },
    }),
    prisma.tournamentInvite.updateMany({
      where: { tournamentId: tournament.id, playerId, status: 'pending' },
      data: { status: 'accepted', respondedAt: new Date() },
    }),
  ]);

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournament.id },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournament.id);
  return { ok: true, tournament: mapDetail(updated, { playerId, isStaff }) };
}

export async function sendTournamentInvites(input: {
  readonly tournamentId: string;
  readonly invitedById: string;
  readonly playerIds: ReadonlyArray<string>;
  readonly message?: string | null;
}): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 404; message: string }
> {
  const tournament = await prisma.tournament.findUnique({ where: { id: input.tournamentId } });
  if (!tournament) {
    return { ok: false, status: 404, message: 'Турнир не найден' };
  }
  if (tournament.status !== 'draft' && tournament.status !== 'registration') {
    return {
      ok: false,
      status: 400,
      message: 'Приглашения можно отправлять только до старта сетки',
    };
  }

  const uniquePlayerIds = [...new Set(input.playerIds.filter((id) => UUID_RE.test(id)))];
  if (uniquePlayerIds.length === 0) {
    return { ok: false, status: 400, message: 'Выберите хотя бы одного игрока' };
  }

  const existingPlayers = await prisma.player.findMany({
    where: { id: { in: uniquePlayerIds } },
    select: { id: true },
  });
  const validIds = existingPlayers.map((player) => player.id);
  if (validIds.length === 0) {
    return { ok: false, status: 404, message: 'Указанные игроки не найдены' };
  }

  const cleanMessage = input.message?.trim() || null;

  await prisma.$transaction(
    validIds.map((playerId) =>
      prisma.tournamentInvite.upsert({
        where: {
          tournamentId_playerId: {
            tournamentId: input.tournamentId,
            playerId,
          },
        },
        create: {
          tournamentId: input.tournamentId,
          playerId,
          invitedById: input.invitedById,
          status: 'pending',
          message: cleanMessage,
        },
        update: {
          invitedById: input.invitedById,
          status: 'pending',
          message: cleanMessage,
          respondedAt: null,
        },
      })
    )
  );

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: input.tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(input.tournamentId);
  return {
    ok: true,
    tournament: mapDetail(updated, { playerId: input.invitedById, isStaff: true }),
  };
}

export async function revokeTournamentInvite(
  tournamentId: string,
  inviteId: string,
  actorId: string
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 404; message: string }
> {
  const invite = await prisma.tournamentInvite.findFirst({
    where: { id: inviteId, tournamentId },
  });
  if (!invite) {
    return { ok: false, status: 404, message: 'Приглашение не найдено' };
  }
  await prisma.tournamentInvite.update({
    where: { id: invite.id },
    data: { status: 'revoked', respondedAt: new Date() },
  });
  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournamentId);
  return {
    ok: true,
    tournament: mapDetail(updated, { playerId: actorId, isStaff: true }),
  };
}

export async function respondToTournamentInviteAction(input: {
  readonly inviteId: string;
  readonly playerId: string;
  readonly isStaff: boolean;
  readonly action: 'accept' | 'decline';
}): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 403 | 404; message: string }
> {
  const invite = await prisma.tournamentInvite.findUnique({
    where: { id: input.inviteId },
    include: {
      tournament: {
        include: { _count: { select: { participants: true } } },
      },
    },
  });
  if (!invite) {
    return { ok: false, status: 404, message: 'Приглашение не найдено' };
  }
  if (invite.playerId !== input.playerId) {
    return { ok: false, status: 403, message: 'Это приглашение адресовано другому игроку' };
  }
  if (invite.status !== 'pending') {
    return { ok: false, status: 400, message: 'Приглашение уже не активно' };
  }

  if (input.action === 'decline') {
    await prisma.tournamentInvite.update({
      where: { id: invite.id },
      data: { status: 'declined', respondedAt: new Date() },
    });
    const updated = await prisma.tournament.findUniqueOrThrow({
      where: { id: invite.tournamentId },
      include: tournamentDetailInclude,
    });
    publishTournamentUpdated(invite.tournamentId);
    return {
      ok: true,
      tournament: mapDetail(updated, { playerId: input.playerId, isStaff: input.isStaff }),
    };
  }

  if (invite.tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Регистрация на этот турнир сейчас закрыта' };
  }

  const already = await prisma.tournamentParticipant.findUnique({
    where: {
      tournamentId_playerId: {
        tournamentId: invite.tournamentId,
        playerId: input.playerId,
      },
    },
  });

  if (!already && invite.tournament._count.participants >= invite.tournament.maxParticipants) {
    return { ok: false, status: 400, message: 'Все слоты турнира уже заняты' };
  }

  await prisma.$transaction([
    prisma.tournamentInvite.update({
      where: { id: invite.id },
      data: { status: 'accepted', respondedAt: new Date() },
    }),
    ...(already
      ? []
      : [
          prisma.tournamentParticipant.create({
            data: {
              tournamentId: invite.tournamentId,
              playerId: input.playerId,
            },
          }),
        ]),
  ]);

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: invite.tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(invite.tournamentId);
  return {
    ok: true,
    tournament: mapDetail(updated, { playerId: input.playerId, isStaff: input.isStaff }),
  };
}

export async function addTournamentParticipantManually(
  tournamentId: string,
  playerId: string,
  actorId: string
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 404; message: string }
> {
  const tournament = await prisma.tournament.findUnique({
    where: { id: tournamentId },
    include: { _count: { select: { participants: true } } },
  });
  if (!tournament) {
    return { ok: false, status: 404, message: 'Турнир не найден' };
  }
  if (tournament.status !== 'draft' && tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Нельзя менять состав после старта сетки' };
  }
  const player = await prisma.player.findUnique({
    where: { id: playerId },
    select: { id: true },
  });
  if (!player) {
    return { ok: false, status: 404, message: 'Игрок не найден' };
  }
  const existing = await prisma.tournamentParticipant.findUnique({
    where: { tournamentId_playerId: { tournamentId, playerId } },
  });
  if (!existing) {
    if (tournament._count.participants >= tournament.maxParticipants) {
      return { ok: false, status: 400, message: 'Достигнут лимит участников' };
    }
    await prisma.tournamentParticipant.create({
      data: { tournamentId, playerId },
    });
  }

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournamentId);
  return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
}

export async function removeTournamentParticipant(
  tournamentId: string,
  playerId: string,
  actorId: string
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 404; message: string }
> {
  const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
  if (!tournament) {
    return { ok: false, status: 404, message: 'Турнир не найден' };
  }
  if (tournament.status !== 'draft' && tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Нельзя удалять участников после старта сетки' };
  }
  await prisma.tournamentParticipant.deleteMany({
    where: { tournamentId, playerId },
  });

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournamentId);
  return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
}

export async function updateTournamentSeeds(
  tournamentId: string,
  seeds: ReadonlyArray<{ playerId: string; seed: number }>,
  actorId: string
): Promise<
  | { ok: true; tournament: TournamentsModel.tournamentDetail }
  | { ok: false; status: 400 | 404; message: string }
> {
  const tournament = await prisma.tournament.findUnique({ where: { id: tournamentId } });
  if (!tournament) {
    return { ok: false, status: 404, message: 'Турнир не найден' };
  }
  if (tournament.status !== 'draft' && tournament.status !== 'registration') {
    return { ok: false, status: 400, message: 'Посев нельзя менять после старта сетки' };
  }

  await prisma.$transaction(
    seeds.map((entry) =>
      prisma.tournamentParticipant.updateMany({
        where: { tournamentId, playerId: entry.playerId },
        data: { seed: entry.seed },
      })
    )
  );

  const updated = await prisma.tournament.findUniqueOrThrow({
    where: { id: tournamentId },
    include: tournamentDetailInclude,
  });
  publishTournamentUpdated(tournamentId);
  return { ok: true, tournament: mapDetail(updated, { playerId: actorId, isStaff: true }) };
}
