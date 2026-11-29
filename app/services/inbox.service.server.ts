import type { IncomingDelivery } from "../domain/types";
import type { Logger } from "../http/logger.server";
import { DuplicateKeyError, withBusyRetry, type DeliveryRepository } from "../repositories/index.server";

export type ReceiveResult = { outcome: "stored" | "duplicate"; deliveryId: number };

export interface InboxService {
  /** Store a verified delivery once. A repeat of the same delivery id only bumps its duplicate count. */
  receive(delivery: IncomingDelivery): Promise<ReceiveResult>;
}

export function createInboxService(deps: { deliveries: DeliveryRepository; logger: Logger }): InboxService {
  const { deliveries, logger } = deps;

  const duplicate = async (id: number): Promise<ReceiveResult> => {
    await deliveries.incrementDuplicate(id);
    return { outcome: "duplicate", deliveryId: id };
  };

  return {
    receive: (d) =>
      withBusyRetry(async () => {
        const existing = await deliveries.findIdByKey(d.shop, d.webhookId);
        if (existing) return duplicate(existing);
        try {
          const id = await deliveries.insert(d);
          logger.info("delivery.stored", { deliveryId: id, shop: d.shop, handle: d.handle, webhookId: d.webhookId });
          return { outcome: "stored", deliveryId: id } as const;
        } catch (err) {
          if (!(err instanceof DuplicateKeyError)) throw err;
          // Lost a race with a parallel copy of the same delivery.
          const id = await deliveries.findIdByKey(d.shop, d.webhookId);
          if (!id) throw err;
          return duplicate(id);
        }
      }),
  };
}
