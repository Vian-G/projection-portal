import * as THREE from 'three';

const WORLD_SCALE = 1 / 0.18;

export class VoxelScene {
  scene = new THREE.Scene();
  world = new THREE.Group();
  water = new THREE.Group();
  clouds = new THREE.Group();

  constructor(width: number, height: number) {
    this.scene.background = new THREE.Color(0xa5cddd);
    this.scene.fog = new THREE.Fog(0xe5c4ab, 8 * WORLD_SCALE, 23 * WORLD_SCALE);
    this.world.scale.setScalar(WORLD_SCALE);
    this.scene.add(this.world);

    this.scene.add(new THREE.HemisphereLight(
      0xffe6bd, 0x687a62, 2.0
    ));

    const sunLight = new THREE.DirectionalLight(
      0xffcf91, 2.4
    );
    sunLight.position.set(-5, 8, -3);
    this.scene.add(sunLight);

    const b = 0.18;
    const base = -0.84;
    let seed = 42;

    const rand = () => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    type Block = [number,number,number,
                  number,number,number,number];

    const blocks: Block[] = [];
    const waters: Block[] = [];
    const clouds: Block[] = [];

    const cube = (
      x:number, y:number, z:number,
      color:number, sx=b, sy=b, sz=b
    ) => {
      blocks.push([x,y,z,sx,sy,sz,color]);
    };

    const lake = (x:number,z:number) =>
      (x/2.4)**2 + ((z+4.8)/3.1)**2 < 1;

    const terrain = (x:number,z:number) => {
      if (lake(x,z)) return 0;

      const hill =
        Math.sin(x*1.1)*Math.cos(z*0.7)*1.3
        + Math.sin(x*0.4+z*0.45)*1.4;

      const peak = (
        cx:number, cz:number,
        height:number, spread:number
      ) => height * Math.exp(
        -((x-cx)**2+(z-cz)**2)/spread
      );

      const mountains =
        peak(-1.6,-9.5,18,3.5)
        + peak(1.7,-11.5,24,4.0)
        + peak(0.1,-13.0,16,3.0);

      return Math.max(1,
        Math.round(2 + hill + mountains));
    };

    const grass = [
      0x659b38, 0x76a846, 0x82ad45, 0x5f9636
    ];

    for (let ix=-34; ix<=34; ix++) {
      for (let iz=3; iz<83; iz++) {
        const x=ix*b, z=-iz*b;
        const h=terrain(x,z);
        const top=base+h*b;

        for(let k=0;k<h;k++) {
          cube(x,base+(k+0.5)*b,z,
            k===h-1
              ? (h>15 ? 0xf0f3f5 :
                 h>9 ? 0x92989b :
                 grass[Math.floor(rand()*grass.length)])
              : (h>9 ? 0x777e82 : 0x886348));
        }

        if(h===0) {
          waters.push([
            x,base+b*0.35,z,b,b*0.2,b,
            rand()>0.5 ? 0x438da8 : 0x559eb7
          ]);
        }
      }
    }

    const tree = (x:number,z:number) => {
      const h=terrain(x,z);
      if(h===0 || h>9) return;

      const y=base+h*b;
      const trunk=4+Math.floor(rand()*3);

      for(let i=0;i<trunk;i++) {
        cube(x,y+(i+0.5)*b,z,0x795033);
      }

      for(let dy=-1;dy<=2;dy++) {
        for(let dx=-2;dx<=2;dx++) {
          for(let dz=-2;dz<=2;dz++) {
            if(Math.abs(dx)+Math.abs(dz)>3) continue;
            if(dy===2 && Math.abs(dx)+Math.abs(dz)>1)
              continue;

            cube(
              x+dx*b,
              y+(trunk+dy)*b,
              z+dz*b,
              rand()>0.4 ? 0x417d36 : 0x568f40
            );
          }
        }
      }
    };

    tree(-1.44,-1.8);
    tree(1.44,-2.5);

    for(let i=0;i<95;i++) {
      const x=Math.round((rand()*11-5.5)/b)*b;
      const z=-Math.round((rand()*11+2)/b)*b;

      if(Math.abs(x)<0.85 && z>-4) continue;
      tree(x,z);
    }

    const batch = (
      data:Block[], parent:THREE.Group,
      material:THREE.Material
    ) => {
      const mesh = new THREE.InstancedMesh(
        new THREE.BoxGeometry(1,1,1),
        material,data.length
      );

      const dummy=new THREE.Object3D();

      data.forEach(([x,y,z,sx,sy,sz,c],i)=>{
        dummy.position.set(x,y,z);
        dummy.scale.set(sx,sy,sz);
        dummy.updateMatrix();
        mesh.setMatrixAt(i,dummy.matrix);
        mesh.setColorAt(i,new THREE.Color(c));
      });

      mesh.instanceMatrix.needsUpdate=true;
      if(mesh.instanceColor)
        mesh.instanceColor.needsUpdate=true;

      parent.add(mesh);
    };

    batch(blocks,this.world,
      new THREE.MeshLambertMaterial());

    batch(waters,this.water,
      new THREE.MeshPhongMaterial({
        shininess:75
      }));

    this.world.add(this.water);

    for(let i=0;i<12;i++) {
      const x=rand()*24-12;
      const z=-8-rand()*13;
      clouds.push([
        x,3.8+rand(),z,
        1.5+rand()*2,0.22,0.75,0xfff4e1
      ]);
    }

    batch(clouds,this.clouds,
      new THREE.MeshBasicMaterial());

    this.clouds.scale.setScalar(WORLD_SCALE);
    this.scene.add(this.clouds);

    const sun=new THREE.Mesh(
      new THREE.PlaneGeometry(1.5,1.5),
      new THREE.MeshBasicMaterial({
        color:0xffe3a1,fog:false
      })
    );

    sun.position.set(-4,3.0,-19);
    sun.position.multiplyScalar(WORLD_SCALE);
    sun.scale.setScalar(WORLD_SCALE);
    this.scene.add(sun);

    this.setScreenSize(width,height);
  }

  setScreenSize(_width:number,height:number) {
    this.world.position.y=-height/2+0.36;
  }

  update(time:number) {
    this.water.position.y=Math.sin(time*0.0015)*0.006;
    this.clouds.position.x=Math.sin(time*0.00002)*1.5;
  }
}
