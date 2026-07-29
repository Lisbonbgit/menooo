import { IsString, MinLength } from 'class-validator';

export class CourierPairDto {
  @IsString()
  @MinLength(1)
  code!: string;
}
