import { Router } from 'express'
import { providerController } from '../controllers/providerController.js'

export function createProviderRouter({
  controller = providerController,
} = {}) {
  const router = Router()
  router.get('/providers', controller.getProviderAvailability)
  return router
}

export default createProviderRouter()
