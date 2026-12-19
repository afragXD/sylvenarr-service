-- CreateEnum
CREATE TYPE "TournamentVisibility" AS ENUM ('open', 'closed');

-- CreateEnum
CREATE TYPE "TournamentFormat" AS ENUM ('single_elimination');

-- CreateEnum
CREATE TYPE "TournamentStatus" AS ENUM ('draft', 'registration', 'running', 'finished', 'cancelled');

-- CreateEnum
CREATE TYPE "TournamentSeedingMode" AS ENUM ('pts_desc', 'random', 'manual');

-- CreateEnum
CREATE TYPE "TournamentParticipantStatus" AS ENUM ('registered', 'eliminated', 'withdrawn', 'disqualified');

-- CreateEnum
CREATE TYPE "TournamentInviteStatus" AS ENUM ('pending', 'accepted', 'declined', 'revoked');

-- CreateEnum
CREATE TYPE "TournamentMatchStatus" AS ENUM ('pending', 'scheduled', 'ready_check', 'in_progress', 'finished', 'bye', 'cancelled');

-- CreateEnum
CREATE TYPE "TournamentGameOutcome" AS ENUM ('player1_win', 'player2_win', 'draw', 'walkover_p1', 'walkover_p2');

-- CreateTable
CREATE TABLE "Tournament" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "coverUrl" TEXT,
    "visibility" "TournamentVisibility" NOT NULL DEFAULT 'open',
    "format" "TournamentFormat" NOT NULL DEFAULT 'single_elimination',
    "status" "TournamentStatus" NOT NULL DEFAULT 'draft',
    "seedingMode" "TournamentSeedingMode" NOT NULL DEFAULT 'pts_desc',
    "maxParticipants" INTEGER NOT NULL DEFAULT 16,
    "bestOf" INTEGER NOT NULL DEFAULT 1,
    "finalBestOf" INTEGER NOT NULL DEFAULT 3,
    "hasThirdPlaceMatch" BOOLEAN NOT NULL DEFAULT false,
    "inviteCode" TEXT,
    "minPts" INTEGER,
    "maxPts" INTEGER,
    "registrationStartsAt" TIMESTAMP(3),
    "registrationEndsAt" TIMESTAMP(3),
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3),
    "checkInWindowMinutes" INTEGER NOT NULL DEFAULT 15,
    "rules" JSONB NOT NULL,
    "createdById" UUID NOT NULL,
    "winnerPlayerId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Tournament_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentParticipant" (
    "id" UUID NOT NULL,
    "tournamentId" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "seed" INTEGER,
    "status" "TournamentParticipantStatus" NOT NULL DEFAULT 'registered',
    "finalPlacement" INTEGER,
    "registeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TournamentParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentInvite" (
    "id" UUID NOT NULL,
    "tournamentId" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "invitedById" UUID NOT NULL,
    "status" "TournamentInviteStatus" NOT NULL DEFAULT 'pending',
    "message" TEXT,
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TournamentInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentRound" (
    "id" UUID NOT NULL,
    "tournamentId" UUID NOT NULL,
    "roundNumber" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "isThirdPlace" BOOLEAN NOT NULL DEFAULT false,
    "bestOf" INTEGER NOT NULL DEFAULT 1,
    "scheduledAt" TIMESTAMP(3),

    CONSTRAINT "TournamentRound_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentMatch" (
    "id" UUID NOT NULL,
    "tournamentId" UUID NOT NULL,
    "roundId" UUID NOT NULL,
    "roundNumber" INTEGER NOT NULL,
    "slotIndex" INTEGER NOT NULL,
    "isThirdPlace" BOOLEAN NOT NULL DEFAULT false,
    "status" "TournamentMatchStatus" NOT NULL DEFAULT 'pending',
    "player1Id" UUID,
    "player2Id" UUID,
    "player1Score" INTEGER NOT NULL DEFAULT 0,
    "player2Score" INTEGER NOT NULL DEFAULT 0,
    "winnerId" UUID,
    "player1ReadyAt" TIMESTAMP(3),
    "player2ReadyAt" TIMESTAMP(3),
    "scheduledAt" TIMESTAMP(3),
    "bestOf" INTEGER NOT NULL DEFAULT 1,
    "nextMatchId" UUID,
    "nextMatchSlot" INTEGER,
    "loserNextMatchId" UUID,
    "loserNextMatchSlot" INTEGER,
    "walkoverNote" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TournamentMatchGame" (
    "id" UUID NOT NULL,
    "tournamentMatchId" UUID NOT NULL,
    "gameNumber" INTEGER NOT NULL,
    "matchId" UUID,
    "winnerPlayerId" UUID,
    "outcome" "TournamentGameOutcome",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "TournamentMatchGame_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tournament_slug_key" ON "Tournament"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "Tournament_inviteCode_key" ON "Tournament"("inviteCode");

-- CreateIndex
CREATE INDEX "Tournament_status_startsAt_idx" ON "Tournament"("status", "startsAt");

-- CreateIndex
CREATE INDEX "Tournament_visibility_status_idx" ON "Tournament"("visibility", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentParticipant_tournamentId_playerId_key" ON "TournamentParticipant"("tournamentId", "playerId");

-- CreateIndex
CREATE INDEX "TournamentParticipant_tournamentId_seed_idx" ON "TournamentParticipant"("tournamentId", "seed");

-- CreateIndex
CREATE INDEX "TournamentParticipant_playerId_idx" ON "TournamentParticipant"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentInvite_tournamentId_playerId_key" ON "TournamentInvite"("tournamentId", "playerId");

-- CreateIndex
CREATE INDEX "TournamentInvite_playerId_status_idx" ON "TournamentInvite"("playerId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentRound_tournamentId_roundNumber_key" ON "TournamentRound"("tournamentId", "roundNumber");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentMatch_tournamentId_roundNumber_slotIndex_key" ON "TournamentMatch"("tournamentId", "roundNumber", "slotIndex");

-- CreateIndex
CREATE INDEX "TournamentMatch_tournamentId_idx" ON "TournamentMatch"("tournamentId");

-- CreateIndex
CREATE INDEX "TournamentMatch_player1Id_idx" ON "TournamentMatch"("player1Id");

-- CreateIndex
CREATE INDEX "TournamentMatch_player2Id_idx" ON "TournamentMatch"("player2Id");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentMatchGame_matchId_key" ON "TournamentMatchGame"("matchId");

-- CreateIndex
CREATE UNIQUE INDEX "TournamentMatchGame_tournamentMatchId_gameNumber_key" ON "TournamentMatchGame"("tournamentMatchId", "gameNumber");

-- AddForeignKey
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_winnerPlayerId_fkey" FOREIGN KEY ("winnerPlayerId") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentParticipant" ADD CONSTRAINT "TournamentParticipant_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentParticipant" ADD CONSTRAINT "TournamentParticipant_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentInvite" ADD CONSTRAINT "TournamentInvite_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentInvite" ADD CONSTRAINT "TournamentInvite_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "Player"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentInvite" ADD CONSTRAINT "TournamentInvite_invitedById_fkey" FOREIGN KEY ("invitedById") REFERENCES "Player"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentRound" ADD CONSTRAINT "TournamentRound_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_roundId_fkey" FOREIGN KEY ("roundId") REFERENCES "TournamentRound"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_player1Id_fkey" FOREIGN KEY ("player1Id") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_player2Id_fkey" FOREIGN KEY ("player2Id") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_winnerId_fkey" FOREIGN KEY ("winnerId") REFERENCES "Player"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_nextMatchId_fkey" FOREIGN KEY ("nextMatchId") REFERENCES "TournamentMatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatch" ADD CONSTRAINT "TournamentMatch_loserNextMatchId_fkey" FOREIGN KEY ("loserNextMatchId") REFERENCES "TournamentMatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatchGame" ADD CONSTRAINT "TournamentMatchGame_tournamentMatchId_fkey" FOREIGN KEY ("tournamentMatchId") REFERENCES "TournamentMatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TournamentMatchGame" ADD CONSTRAINT "TournamentMatchGame_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE SET NULL ON UPDATE CASCADE;
