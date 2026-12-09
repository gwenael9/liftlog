import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import {
  Exercise,
  MuscleGroup,
  TrackingType,
} from "./entities/exercise.entity";
import { SessionSet } from "../session-sets/entities/session-set.entity";
import { CreateExerciseDto } from "./dto/create-exercise.dto";
import { UpdateExerciseDto } from "./dto/update-exercise.dto";

export type ExerciseWithPr = Exercise & { pr: string | null };

@Injectable()
export class ExercisesService {
  constructor(
    @InjectRepository(Exercise)
    private readonly exercisesRepository: Repository<Exercise>,
    @InjectRepository(SessionSet)
    private readonly setsRepository: Repository<SessionSet>,
  ) {}

  async findAll(
    userId: string,
    muscleGroup?: MuscleGroup,
    isAdmin = false,
  ): Promise<ExerciseWithPr[]> {
    const muscleFilter = muscleGroup ? { muscle_group: muscleGroup } : {};
    const exercises = isAdmin
      ? await this.exercisesRepository.find({
          where: muscleFilter,
          order: { slug: "ASC" },
        })
      : await this.exercisesRepository.find({
          where: [
            { is_global: true, ...muscleFilter },
            { created_by: userId, ...muscleFilter },
          ],
        });
    return this.withPersonalRecords(exercises, userId);
  }

  async findOne(
    id: string,
    userId: string,
    isAdmin = false,
  ): Promise<ExerciseWithPr> {
    const exercise = await this.exercisesRepository.findOne({ where: { id } });
    if (!exercise) {
      throw new NotFoundException("Exercise not found");
    }
    if (!isAdmin && !exercise.is_global && exercise.created_by !== userId) {
      throw new ForbiddenException("Access denied");
    }
    const [withPr] = await this.withPersonalRecords([exercise], userId);
    return withPr;
  }

  async create(
    dto: CreateExerciseDto,
    userId: string,
    isAdmin = false,
  ): Promise<Exercise> {
    const exercise = this.exercisesRepository.create({
      ...dto,
      created_by: userId,
      is_global: isAdmin,
    });
    return this.exercisesRepository.save(exercise);
  }

  async update(
    id: string,
    dto: UpdateExerciseDto,
    userId: string,
    isAdmin = false,
  ): Promise<Exercise> {
    const exercise = await this.exercisesRepository.findOne({ where: { id } });
    if (!exercise) {
      throw new NotFoundException("Exercise not found");
    }
    if (!isAdmin && exercise.created_by !== userId) {
      throw new ForbiddenException("You can only modify your own exercises");
    }

    Object.assign(exercise, dto);
    return this.exercisesRepository.save(exercise);
  }

  async remove(id: string, userId: string, isAdmin = false): Promise<void> {
    const exercise = await this.exercisesRepository.findOne({ where: { id } });
    if (!exercise) {
      throw new NotFoundException("Exercise not found");
    }
    if (!isAdmin && exercise.created_by !== userId) {
      throw new ForbiddenException("You can only delete your own exercises");
    }
    await this.exercisesRepository.remove(exercise);
  }

  private async withPersonalRecords(
    exercises: Exercise[],
    userId: string,
  ): Promise<ExerciseWithPr[]> {
    if (exercises.length === 0) return [];

    const rows = await this.setsRepository
      .createQueryBuilder("ss")
      .innerJoin("ss.session", "s")
      .where("s.user_id = :userId", { userId })
      .andWhere("ss.exercise_id IN (:...ids)", {
        ids: exercises.map((e) => e.id),
      })
      .select("ss.exercise_id", "exercise_id")
      .addSelect("MAX(ss.weight_kg)", "max_weight_kg")
      .addSelect("MAX(ss.duration_min)", "max_duration_min")
      .groupBy("ss.exercise_id")
      .getRawMany<{
        exercise_id: string;
        max_weight_kg: string | null;
        max_duration_min: number | string | null;
      }>();

    const byExercise = new Map(rows.map((r) => [r.exercise_id, r]));

    return exercises.map((exercise) => {
      const row = byExercise.get(exercise.id);
      let pr: string | null = null;
      if (row) {
        if (exercise.tracking_type === TrackingType.DURATION) {
          if (row.max_duration_min != null) {
            pr = `${Number(row.max_duration_min)} min`;
          }
        } else if (row.max_weight_kg != null) {
          pr = `${parseFloat(row.max_weight_kg)} kg`;
        }
      }
      return { ...exercise, pr };
    });
  }
}
