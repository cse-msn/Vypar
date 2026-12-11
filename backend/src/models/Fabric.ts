import { Schema, model, type HydratedDocument } from 'mongoose';
import { applyToJSON } from '../utils/toJSON';

export interface IFabric {
  /** Fabric name shown in the product form, e.g. "Cotton", "Georgette". */
  name: string;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type FabricDoc = HydratedDocument<IFabric>;

const fabricSchema = new Schema<IFabric>(
  {
    name: { type: String, required: true, trim: true, unique: true, index: true },
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);

applyToJSON(fabricSchema);

export const Fabric = model<IFabric>('Fabric', fabricSchema);

/** Options the list starts with; seeded once (see `runDataMigrations`), then fully owner-managed. */
export const DEFAULT_FABRICS = ['Cotton', 'Rayon', 'Crepe', 'Georgette'];
