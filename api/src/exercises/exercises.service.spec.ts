import { Test, TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { NotFoundException, ForbiddenException } from "@nestjs/common";
import { Repository } from "typeorm";
import { ExercisesService } from "./exercises.service";
import { Exercise, MuscleGroup, TrackingType } from "./entities/exercise.entity";
import { SessionSet } from "../session-sets/entities/session-set.entity";

type MockRepo = Partial<Record<keyof Repository<Exercise>, jest.Mock>>;

const createMockRepo = (): MockRepo => ({
  find: jest.fn(),
  findOne: jest.fn(),
  create: jest.fn(),
  save: jest.fn(),
  remove: jest.fn(),
});

const createMockSetsRepo = (rows: unknown[] = []) => {
  const qb = {
    innerJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    addSelect: jest.fn().mockReturnThis(),
    groupBy: jest.fn().mockReturnThis(),
    getRawMany: jest.fn().mockResolvedValue(rows),
  };
  return { qb, repo: { createQueryBuilder: jest.fn().mockReturnValue(qb) } };
};

describe("ExercisesService", () => {
  let service: ExercisesService;
  let repo: MockRepo;
  let sets: ReturnType<typeof createMockSetsRepo>;

  const globalExercise: Exercise = {
    id: "ex-global",
    created_by: null,
    creator: null,
    slug: "push_up",
    muscle_group: MuscleGroup.CHEST,
    is_global: true,
    tracking_type: TrackingType.STRENGTH,
    notes: null,
    created_at: new Date(),
  };

  const ownedExercise: Exercise = {
    ...globalExercise,
    id: "ex-owned",
    created_by: "user-1",
    is_global: false,
  };

  beforeEach(async () => {
    repo = createMockRepo();
    sets = createMockSetsRepo();
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ExercisesService,
        { provide: getRepositoryToken(Exercise), useValue: repo },
        { provide: getRepositoryToken(SessionSet), useValue: sets.repo },
      ],
    }).compile();

    service = module.get(ExercisesService);
  });

  describe("findAll", () => {
    it("filters to global + own exercises for non-admin", async () => {
      repo.find!.mockResolvedValue([globalExercise, ownedExercise]);

      const result = await service.findAll("user-1", undefined, false);

      expect(repo.find).toHaveBeenCalledWith({
        where: [
          { is_global: true },
          { created_by: "user-1" },
        ],
      });
      expect(result).toEqual([
        { ...globalExercise, pr: null },
        { ...ownedExercise, pr: null },
      ]);
    });

    it("attaches the user's PR (max weight or max duration)", async () => {
      const durationExercise: Exercise = {
        ...globalExercise,
        id: "ex-plank",
        slug: "plank",
        tracking_type: TrackingType.DURATION,
      };
      repo.find!.mockResolvedValue([globalExercise, durationExercise, ownedExercise]);
      sets.qb.getRawMany.mockResolvedValue([
        { exercise_id: "ex-global", max_weight_kg: "102.50", max_duration_min: null },
        { exercise_id: "ex-plank", max_weight_kg: null, max_duration_min: 4 },
      ]);

      const result = await service.findAll("user-1", undefined, false);

      expect(sets.qb.where).toHaveBeenCalledWith("s.user_id = :userId", {
        userId: "user-1",
      });
      expect(result.map((e) => e.pr)).toEqual(["102.5 kg", "4 min", null]);
    });

    it("skips the PR query when no exercise matches", async () => {
      repo.find!.mockResolvedValue([]);

      const result = await service.findAll("user-1", undefined, false);

      expect(result).toEqual([]);
      expect(sets.repo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it("returns all exercises unfiltered by ownership for admin", async () => {
      repo.find!.mockResolvedValue([globalExercise, ownedExercise]);

      await service.findAll("admin-1", undefined, true);

      expect(repo.find).toHaveBeenCalledWith({
        where: {},
        order: { slug: "ASC" },
      });
    });

    it("applies muscle_group filter", async () => {
      repo.find!.mockResolvedValue([]);

      await service.findAll("user-1", MuscleGroup.BACK, false);

      expect(repo.find).toHaveBeenCalledWith({
        where: [
          { is_global: true, muscle_group: MuscleGroup.BACK },
          { created_by: "user-1", muscle_group: MuscleGroup.BACK },
        ],
      });
    });
  });

  describe("findOne", () => {
    it("returns exercise when global", async () => {
      repo.findOne!.mockResolvedValue(globalExercise);

      const result = await service.findOne("ex-global", "user-1", false);

      expect(result).toEqual({ ...globalExercise, pr: null });
    });

    it("throws NotFoundException when missing", async () => {
      repo.findOne!.mockResolvedValue(null);

      await expect(
        service.findOne("missing", "user-1", false),
      ).rejects.toThrow(NotFoundException);
    });

    it("throws ForbiddenException for non-owner, non-global, non-admin", async () => {
      repo.findOne!.mockResolvedValue(ownedExercise);

      await expect(
        service.findOne("ex-owned", "other-user", false),
      ).rejects.toThrow(ForbiddenException);
    });

    it("allows admin to access any exercise", async () => {
      repo.findOne!.mockResolvedValue(ownedExercise);

      const result = await service.findOne("ex-owned", "other-user", true);

      expect(result).toEqual({ ...ownedExercise, pr: null });
    });
  });

  describe("create", () => {
    it("sets created_by and is_global from caller", async () => {
      const dto = { slug: "squat", muscle_group: MuscleGroup.LEGS };
      repo.create!.mockReturnValue({ ...dto, created_by: "user-1", is_global: true });
      repo.save!.mockImplementation((e) => Promise.resolve(e));

      await service.create(dto as any, "user-1", true);

      expect(repo.create).toHaveBeenCalledWith({
        ...dto,
        created_by: "user-1",
        is_global: true,
      });
    });
  });

  describe("update", () => {
    it("throws NotFoundException when missing", async () => {
      repo.findOne!.mockResolvedValue(null);

      await expect(
        service.update("missing", {}, "user-1", false),
      ).rejects.toThrow(NotFoundException);
    });

    it("throws ForbiddenException when non-owner non-admin updates", async () => {
      repo.findOne!.mockResolvedValue(ownedExercise);

      await expect(
        service.update("ex-owned", { notes: "x" }, "other-user", false),
      ).rejects.toThrow(ForbiddenException);
    });

    it("allows owner to update their own exercise", async () => {
      repo.findOne!.mockResolvedValue({ ...ownedExercise });
      repo.save!.mockImplementation((e) => Promise.resolve(e));

      const result = await service.update(
        "ex-owned",
        { notes: "updated" },
        "user-1",
        false,
      );

      expect(result.notes).toBe("updated");
    });
  });

  describe("remove", () => {
    it("throws NotFoundException when missing", async () => {
      repo.findOne!.mockResolvedValue(null);

      await expect(service.remove("missing", "user-1", false)).rejects.toThrow(
        NotFoundException,
      );
    });

    it("throws ForbiddenException when non-owner non-admin removes", async () => {
      repo.findOne!.mockResolvedValue(ownedExercise);

      await expect(
        service.remove("ex-owned", "other-user", false),
      ).rejects.toThrow(ForbiddenException);
    });

    it("allows admin to remove any exercise", async () => {
      repo.findOne!.mockResolvedValue(ownedExercise);
      repo.remove!.mockResolvedValue(ownedExercise);

      await service.remove("ex-owned", "admin-1", true);

      expect(repo.remove).toHaveBeenCalledWith(ownedExercise);
    });
  });
});
