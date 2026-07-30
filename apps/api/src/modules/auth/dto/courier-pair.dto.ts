import { IsString, MaxLength, MinLength } from 'class-validator';

export class CourierPairDto {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  code!: string;
}
