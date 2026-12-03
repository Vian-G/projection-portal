import * as THREE from 'three';
import {
  SparkRenderer, SplatMesh
} from '../../../../work/spark.module.js';

export class PhotoScene {
  scene = new THREE.Scene();
  ready = false;
  status = 'Loading garden...';

  constructor(
    renderer: THREE.WebGLRenderer,
    distance: number
  ) {
    this.scene.background =
      new THREE.Color(0xadc9df);

    const spark = new SparkRenderer({ renderer });
    this.scene.add(spark);

    const script = document.createElement('script');
    script.src = './garden-data.js';

    script.onerror = () => {
      this.status = 'Garden asset failed to load';
    };

    script.onload = async () => {
      try {
        const g = globalThis as any;
        const binary = atob(g.portalGarden);
        delete g.portalGarden;

        const bytes = new Uint8Array(binary.length);
        for (let i=0; i<binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }

        const garden = new SplatMesh({
          fileBytes: bytes,
          fileName: 'garden.splat'
        });

        // Convert the scan to upright coordinates.
        const flip = new THREE.Quaternion(1,0,0,0);
        const upright = new THREE.Quaternion()
          .setFromUnitVectors(
            new THREE.Vector3(-0.01,0.877,0.48)
              .normalize(),
            new THREE.Vector3(0,1,0)
          );

        garden.quaternion.copy(upright.multiply(flip));

        // Align a known garden viewpoint with
        // the portal's neutral viewing position.
        const reference = new THREE.PerspectiveCamera();
        reference.position.set(-3.15,0.43,0.36);
        reference.lookAt(1.5,-2.81,-0.36);

        const root = new THREE.Group();

        root.quaternion.copy(reference.quaternion)
          .invert();

        root.position.copy(reference.position)
          .applyQuaternion(root.quaternion)
          .negate();

        root.position.z += distance;
        root.add(garden);
        this.scene.add(root);

        await garden.initialized;

        this.ready = true;
        this.status = 'Photorealistic garden';

      } catch (error) {
        this.status = String(error);
      }
    };

    document.head.appendChild(script);
  }
}
