import { IsOptional, IsString } from 'class-validator';

export class AssignCourierDto {
  @IsOptional() @IsString() courierId!: string | null;
}
